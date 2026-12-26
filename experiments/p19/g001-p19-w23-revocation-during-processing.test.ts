/**
 * G001-R03 (REV-G-001-76, BC09, P0) — W23: REVOCATION DURING
 * PROCESSING — the MID-TURN ASSOCIATION RE-EVALUATION.
 *
 * THE FINDING THIS CLOSES: the ingress seam acquired the associations
 * vector ONCE before runGovernedTurn and re-used the SAME vector at the
 * pre-delivery review. That proves the updates BETWEEN turns (W03), but a
 * revocation DURING an in-flight turn was NOT re-checked: the reply —
 * produced UNDER a link that was revoked mid-inference — could still be
 * delivered. REQUIRED (REV-G-001-76): the association re-evaluation stays
 * DISTINCT at the relevant points (context acquisition / memory acquired
 * through the association / association-dependent operations / the
 * delivery of information obtained THROUGH the association) and a
 * mid-turn revocation is honoured.
 *
 * THE RULE (conservative + explicit — the seam CANNOT semantically parse
 * the model's text): at the DELIVERY boundary (inside the pre-delivery
 * review) the seam RE-READS the associations through the SAME live reader
 * (NO cache); a link ACTIVE at the context acquisition that is
 * ABSENT/revoked at delivery WITHHOLDS the delivery with the EXPLICIT
 * code P18-INGRESS-ASSOCIATION-REVOKED-DURING-TURN — UNLESS the reply is
 * independently authorized through the principal's OWN binding/policy
 * (the FROZEN evaluateChannelAction re-evaluated with the CURRENT vector:
 * the association dimension of the pre-delivery authority recheck).
 * Normal operations the principal is STILL independently authorized for
 * continue (the exception). The INDEPENDENT counter
 * associationRevokedDuringTurn tallies the DETECTIONS (the re-read
 * fired — NEVER the record count as proof).
 *
 * THE CASES (each with a deterministic barrier holding the turn IN
 * FLIGHT — a runGovernedTurn stub that yields control so the test
 * mutates the authoritative state MID-turn):
 *   A. POSITIVE: the link is revoked DURING inference, the turn ran under
 *      the link, the reply is NOT independently authorized (the OWN
 *      whitelist carries NO reply action) => WITHHELD (the explicit code
 *      + the counter at 1 + ZERO deliveries + the delivery port NEVER
 *      reached). The mid-turn effect executed BEFORE the revocation (the
 *      information WAS legitimately processed — the INDEPENDENT counter
 *      carries a UNIQUE executionId).
 *   B. NEGATIVE / INDEPENDENT: the SAME mid-turn revocation but the
 *      principal REMAINS independently authorized (the OWN whitelist
 *      carries the reply action) => DELIVERED (the exception fires; the
 *      detection counter STILL advances — the re-read FIRED, it did not
 *      blanket-deliver).
 *   C. BETWEEN-TURNS CONTROL (the W03 guarantee, unchanged): the
 *      revocation lands BETWEEN two dispatches => the NEXT dispatch's
 *      ACQUISITION observes the EMPTY vector; NO mid-turn detection
 *      (the counter stays at 0); both dispatches behave per policy.
 *   D. GATE-ABSENT BASELINE (byte-identical): (D1) NO live reader + NO
 *      gate; (D2) a live reader but the gate ABSENT; (D3) the gate
 *      PRESENT but NO reader (INERT) — in ALL THREE the mid-turn
 *      revocation changes NOTHING (delivered; the counter at 0).
 *   M. MUTATION-SENSITIVITY CONTROL: the gate PRESENT + a CACHED reader
 *      (the vector captured at acquisition — emulating the REMOVED
 *      delivery-boundary re-read) => the mid-turn revocation is MISSED
 *      (delivered; the counter at 0). Case A fails under that mutation:
 *      the witness is NOT vacuous.
 *
 * P19-R07 (verdetto REV-G-001-77, tranche R07 — RAFFINAMENTO BC09) —
 * IL RAFFINAMENTO PRUDENTE: la regola R03 ("la reply e indipendente-
 * mente autorizzata => deliver") e TROPPO LENIENTE — confonde "il
 * principale PUO rispondere" con "la RISPOSTA non usa i dati dell'
 * associazione revocata". La regola RAFFINATA: quando un link e
 * REVOCATO DURANTE il turno, la risposta e WITHHELD se si appoggia a
 * dati acquisiti attraverso quel link; il DEFAULT e il RIFIUTO PRUDENTE
 * a meno che l'INDIPENDENZA dai dati revocati NON sia DEMOSTRATA (il
 * segnale host `revokedDataUsed`: SOLO un `false` ESPlicito dimostra
 * l'indipendenza; ASSENTE / che LANCI / qualsiasi altro valore =>
 * INCERTEZZA => WITHHOLD — fail closed). La FROZEN
 * evaluateChannelAction PUO informare la decisione ma NON e piu il
 * SOLO criterio. NESSUNA seconda inferenza automatica (il provider
 * NON viene ri-eseguito). ADDITIVE + GATED: ENTRAMBI le nuove opzioni
 * (`prudentRevocationWithhold` / `revokedDataUsed`) ASSENTI => la
 * baseline R03/P18 resta byte-identica. NUOVI CASI:
 *   E.  LO SCENARIO della direzione esterna: Luca PUO chattare+
 *       rispondere in autonomia; un'associazione AUTORIZZATA concede
 *       temporaneamente l'accesso alla memoria personale; il provider
 *       ACQUISISCE quella memoria DURANTE l'inferenza; l'associazione
 *       e REVOCATA mid-inference; Luca MANTIENE chat+reply — MA la
 *       risposta CONTENENTE l'informazione dell'associazione deve
 *       ESSERE WITHHELD (rifiuto prudente) ANCHE SE il principale e
 *       indipendentemente autorizzato. Il segnale riporta che la
 *       risposta ha USATO i dati revocati => WITHHELD.
 *   E2. INCERTEZZA fail-closed: il gate prudente PRESENTE ma il
 *       segnale ASSENTE => WITHHOLD (l'incertezza NON degrade mai ad
 *       allow).
 *   E3. INCERTEZZA fail-closed: il segnale LANCI => WITHHOLD.
 *   F.  CONTROLLO POSITIVO: una risposta GENUINAMENTE INDIPENDENTE
 *       dall'associazione (il segnale riporta `false` — l'informazione
 *       NON e passata attraverso il link revocato) => DELIVERED (il
 *       witness PUO fallire in ENTRAMBE le direzioni — mai vacuo).
 *
 * SEAM DISCIPLINE: the FROZEN channel-authority primitives + the P17 LIVE
 * resolution + the P19 LIVE association reader + the FULL P17 administration
 * chain (apply / revoca preview -> apply CAS; the durable tombstone) are
 * REUSED. The revocation is a CAS mutation of the authoritative state (the
 * SAME discipline W03/W28). Node --experimental-strip-types: NO enums, NO
 * namespaces, NO constructor parameter properties. OFFLINE: synthetic
 * identities; NO real communication. real_platform_validation:
 * NOT_PERFORMED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { derivePrincipal } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy, PrincipalAssociation } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { createP18IngressSeam, P18_INGRESS_CODES } from "../../packages/gateway/src/p18-ingress-seam.ts";
import {
  createP19Rig, applyP19Association, revokeP19Association,
  appendP19Invocation, readP19Invocations,
  P19_RIG_PRINCIPALS, P19_RIG_ACCOUNT_WA,
} from "./p19-rig.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(__dirname, "..", "..", "scripts", "g001-test-manifest.json");

const OPERATOR = "host-admin";
/** The SAME synthetic account/conversation shape the rig uses (the seam
 *  derives its binding from the event: channel whatsapp + account +
 *  conversation + sender). */
const MANU_SENDER = P19_RIG_ACCOUNT_WA;
const CHAT = "p19-w23-dm";
const MANU_BINDING: ChannelBinding = { channel: "whatsapp", account: P19_RIG_ACCOUNT_WA, conversation: CHAT, sender: MANU_SENDER, isGroup: false };
const MANU_PRINCIPAL = derivePrincipal(MANU_BINDING);
const WEBUI_PRINCIPAL = P19_RIG_PRINCIPALS.MANU_WEBUI;
const ANSWER = "W23-ANSWER-UNDER-THE-LINK";

/** The reply is NOT independently authorized: the OWN whitelist carries
 *  NO reply action (the reply capability reaches the turn ONLY through
 *  the association dimension). */
const POLICY_WITHOUT_REPLY: ChannelPolicy = { actionWhitelist: ["memory.read"], readableMemory: ["personal"] };
/** The reply IS independently authorized through the OWN binding/policy:
 *  the OWN whitelist carries the reply action (the revoked link is
 *  irrelevant for the reply). */
const POLICY_WITH_REPLY: ChannelPolicy = { actionWhitelist: ["reply", "memory.read"], authorizedRecipients: [MANU_SENDER], readableMemory: ["personal"] };

const evt = (eventId: string, text: string) => ({ eventId, sender: MANU_SENDER, chat: CHAT, text, isGroup: false, conversationKind: "private" });

/** The deterministic in-flight barrier: the governed turn ENTERS (the
 *  test observes the vector acquired at the context acquisition), then
 *  WAITS until released (the test mutates the authoritative state
 *  MID-turn), then completes the generation. */
function mkInFlightStub(observed: { acquired?: readonly PrincipalAssociation[] }) {
  let enteredFn!: () => void;
  let releaseFn!: () => void;
  const entered = new Promise<void>((r) => { enteredFn = r; });
  const held = new Promise<void>((r) => { releaseFn = r; });
  const runGovernedTurn = async (input: { principalId: string; message: string; channelSeam: { associations?: readonly PrincipalAssociation[] } }) => {
    observed.acquired = input.channelSeam.associations;
    enteredFn();
    await held;
    return { text: ANSWER };
  };
  return { runGovernedTurn, entered, release: () => releaseFn() };
}

interface CaseOptions {
  policy: ChannelPolicy;
  /** The revocationDuringTurn gate (ABSENT => the baseline stands). */
  gate: boolean;
  /** P19-R07: the PRUDENT mid-turn withhold gate (ABSENT => the R03
   *  baseline — the lenient rule stands byte-identically). */
  prudent?: boolean;
  /** P19-R07: the independence signal (consulted ONLY when the prudent
   *  gate is PRESENT and a mid-turn revocation is detected). */
  revokedDataUsed?: () => boolean;
  /** The associations reader: "live" = the rig's P19 LIVE reader;
   *  "cached" = the vector captured at acquisition (the mutation
   *  emulation); "absent" = NO reader. */
  reader: "live" | "cached" | "absent";
  cachedVector?: readonly PrincipalAssociation[];
  stub: ReturnType<typeof mkInFlightStub>;
  delivered: Array<{ sendId: string; body: string }>;
}

function mkCaseSeam(rig: ReturnType<typeof createP19Rig>, dir: string, o: CaseOptions) {
  return createP18IngressSeam({
    account: P19_RIG_ACCOUNT_WA,
    ownerSender: "w23-not-the-owner",
    ownerPolicy: { actionWhitelist: [] },
    policyDataDir: dir,
    ...(o.reader === "live" ? { readAssociations: () => rig.readAssociations().associations } : {}),
    ...(o.reader === "cached" ? { readAssociations: () => o.cachedVector ?? [] } : {}),
    ...(o.gate ? { revocationDuringTurn: true } : {}),
    ...(o.prudent ? { prudentRevocationWithhold: true } : {}),
    ...(o.revokedDataUsed ? { revokedDataUsed: o.revokedDataUsed } : {}),
    preDeliveryReview: true,
    recipientBoundDelivery: true,
    runGovernedTurn: o.stub.runGovernedTurn,
    deliver: (rec) => { o.delivered.push({ sendId: rec.sendId, body: rec.body }); return { ok: true }; },
  });
}

/** The shared mid-turn flow: apply the association -> start the turn ->
 *  the stub ENTERS under the ACTIVE link -> the association-scoped effect
 *  executes (the INDEPENDENT counter) -> the revocation lands MID-turn
 *  (the FULL P17 chain — the durable tombstone) -> the turn is released.
 *  Returns the outcome + the counters + the observations. */
async function runMidTurnFlow(opts: {
  rig: ReturnType<typeof createP19Rig>;
  dir: string;
  caseOptions: Omit<CaseOptions, "stub" | "delivered">;
  eventId: string;
  effectLabel: string;
}) {
  const { rig, dir } = opts;
  const applied = applyP19Association(rig.admin, "assoc-" + opts.eventId, MANU_PRINCIPAL, [WEBUI_PRINCIPAL], OPERATOR);
  assert.equal(applied.ok, true, "the association applies through the CAS chain");
  const delivered: Array<{ sendId: string; body: string }> = [];
  const observed: { acquired?: readonly PrincipalAssociation[] } = {};
  const stub = mkInFlightStub(observed);
  const seam = mkCaseSeam(rig, dir, { ...opts.caseOptions, stub, delivered });
  const outcomeP = seam.ingest(evt(opts.eventId, "W23-REQ"));
  await stub.entered;
  // The association-scoped acquisition DURING inference (the information
  // IS legitimately processed BEFORE the revocation lands — the
  // INDEPENDENT append-only counter with a UNIQUE executionId).
  appendP19Invocation(rig.invocationsLog, { tool: "memory.read", label: opts.effectLabel, principalId: MANU_PRINCIPAL, now: () => Date.now() });
  // THE MID-TURN REVOCATION (the FULL P17 chain: preview -> apply CAS;
  // the record becomes a DURABLE tombstone — NEVER a silent deletion).
  const revoked = revokeP19Association(rig.admin, "assoc-" + opts.eventId, OPERATOR);
  assert.equal(revoked.ok, true, "the revocation applies through the explicit chain");
  stub.release();
  const outcome = await outcomeP;
  return { seam, outcome, delivered, observed, stub };
}

async function main() {
  // The manifest round-trip check.
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf-8")) as { suites: Array<{ id: string }> };
  assert.ok(manifest.suites.some((s) => s.id === "g001-p19-w23-revocation-during-processing"), "the suite IS registered in the manifest");

  // ======================================================================
  // CASE A — POSITIVE: the mid-turn revocation WITHHOLDS the delivery
  // (the reply is NOT independently authorized through the OWN
  // binding/policy).
  // ======================================================================
  {
    const dir = mkdtempSync(join(tmpdir(), "oi-p19w23-a-"));
    const rig = createP19Rig({ dataDir: dir });
    try {
      rig.seedPolicy(MANU_PRINCIPAL, "operator", POLICY_WITHOUT_REPLY, OPERATOR);
      const { seam, outcome, delivered, observed } = await runMidTurnFlow({
        rig, dir,
        caseOptions: { policy: POLICY_WITHOUT_REPLY, gate: true, reader: "live" },
        eventId: "w23-a",
        effectLabel: "w23-a-midturn-effect",
      });
      assert.ok(Array.isArray(observed.acquired) && observed.acquired.length === 1, "CASE A: the turn acquired the ACTIVE link at the context acquisition (the turn ran UNDER the association)");
      assert.equal(outcome.ok, false, "CASE A: the reply is WITHHELD (the mid-turn revocation is honoured)");
      assert.equal(outcome.code, P18_INGRESS_CODES.ASSOCIATION_REVOKED_DURING_TURN, "CASE A: the refusal carries the EXPLICIT mid-turn association code");
      assert.equal(delivered.length, 0, "CASE A: the delivery port was NEVER reached (ZERO deliveries)");
      const c = seam.counters();
      assert.equal(c.admittedTurns, 1, "CASE A: the turn WAS admitted (the revocation happened DURING the turn — the ingress discipline is unchanged)");
      assert.equal(c.preDeliveryReviews, 1, "CASE A: the pre-delivery review RAN");
      assert.equal(c.preDeliveryRefusals, 1, "CASE A: the refusal IS counted by the pre-delivery review");
      assert.equal(c.preDeliveryRefusalCodes[P18_INGRESS_CODES.ASSOCIATION_REVOKED_DURING_TURN], 1, "CASE A: the refusal code is tallied");
      assert.equal(c.associationRevokedDuringTurn, 1, "CASE A: the INDEPENDENT counter proves the mid-turn re-read FIRED (the detection is observed — NEVER the record count)");
      assert.equal(c.deliveries, 0, "CASE A: ZERO deliveries");
      // The INDEPENDENT invocation counter: EXACTLY the mid-turn effect
      // (the file count is NOT the proof — every line PARSES with a
      // UNIQUE executionId).
      const invs = readP19Invocations(rig.invocationsLog);
      assert.equal(invs.length, 1, "CASE A: the INDEPENDENT counter carries EXACTLY the mid-turn effect");
      assert.equal(invs[0].label, "w23-a-midturn-effect", "CASE A: the counter record is the mid-turn effect");
      assert.equal(invs[0].executionId.startsWith("p19-inv-1-"), true, "CASE A: the counter record carries a UNIQUE executionId");
      assert.ok(!delivered.some((d) => d.body.includes(ANSWER)), "CASE A: the generated answer NEVER reached the transport (no new disclosure)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // ======================================================================
  // CASE B — NEGATIVE / INDEPENDENT: the SAME mid-turn revocation but the
  // principal REMAINS independently authorized (the OWN whitelist carries
  // the reply action) => DELIVERED. The detection counter STILL advances
  // (the re-read FIRED — the exception delivered, it did not blanket-
  // deliver): an always-withhold implementation fails here.
  // ======================================================================
  {
    const dir = mkdtempSync(join(tmpdir(), "oi-p19w23-b-"));
    const rig = createP19Rig({ dataDir: dir });
    try {
      rig.seedPolicy(MANU_PRINCIPAL, "operator", POLICY_WITH_REPLY, OPERATOR);
      const { seam, outcome, delivered, observed } = await runMidTurnFlow({
        rig, dir,
        caseOptions: { policy: POLICY_WITH_REPLY, gate: true, reader: "live" },
        eventId: "w23-b",
        effectLabel: "w23-b-midturn-effect",
      });
      assert.ok(Array.isArray(observed.acquired) && observed.acquired.length === 1, "CASE B: the turn acquired the ACTIVE link at the context acquisition");
      assert.equal(outcome.ok, true, "CASE B: the reply IS DELIVERED (the principal is independently authorized through the OWN binding/policy — the revoked link is irrelevant for the reply)");
      assert.equal(delivered.length, 1, "CASE B: EXACTLY ONE delivery");
      assert.equal(delivered[0].body, ANSWER, "CASE B: the delivered body IS the generated answer");
      const c = seam.counters();
      assert.equal(c.associationRevokedDuringTurn, 1, "CASE B: the INDEPENDENT counter STILL advances — the mid-turn re-read FIRED and DETECTED the revocation (the exception applied — it was NOT a silent skip)");
      assert.equal(c.preDeliveryRefusals, 0, "CASE B: NO pre-delivery refusal (the exception let the delivery proceed)");
      assert.equal(c.deliveries, 1, "CASE B: ONE delivery counted");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // ======================================================================
  // CASE C — BETWEEN-TURNS CONTROL (the W03 guarantee, unchanged): the
  // revocation lands BETWEEN two dispatches => the NEXT dispatch's
  // ACQUISITION observes the revocation; NO mid-turn detection (the
  // counter stays at 0).
  // ======================================================================
  {
    const dir = mkdtempSync(join(tmpdir(), "oi-p19w23-c-"));
    const rig = createP19Rig({ dataDir: dir });
    try {
      rig.seedPolicy(MANU_PRINCIPAL, "operator", POLICY_WITH_REPLY, OPERATOR);
      const applied = applyP19Association(rig.admin, "assoc-w23-c", MANU_PRINCIPAL, [WEBUI_PRINCIPAL], OPERATOR);
      assert.equal(applied.ok, true, "CASE C: the association applies through the CAS chain");
      const delivered: Array<{ sendId: string; body: string }> = [];
      const observed1: { acquired?: readonly PrincipalAssociation[] } = {};
      const observed2: { acquired?: readonly PrincipalAssociation[] } = {};
      const stub1 = mkInFlightStub(observed1);
      const stub2 = mkInFlightStub(observed2);
      const seam1 = mkCaseSeam(rig, dir, { policy: POLICY_WITH_REPLY, gate: true, reader: "live", stub: stub1, delivered });
      // Dispatch #1 (the association ACTIVE).
      const o1 = seam1.ingest(evt("w23-c-1", "W23-C-REQ-1"));
      await stub1.entered;
      assert.ok(Array.isArray(observed1.acquired) && observed1.acquired.length === 1, "CASE C dispatch #1: the turn acquired the ACTIVE link");
      stub1.release();
      const out1 = await o1;
      assert.equal(out1.ok, true, "CASE C dispatch #1: delivered");
      // BETWEEN the turns: the revocation (the FULL P17 chain — the
      // durable tombstone; the conversation stays open).
      const revoked = revokeP19Association(rig.admin, "assoc-w23-c", OPERATOR);
      assert.equal(revoked.ok, true, "CASE C: the revocation applies through the explicit chain");
      // Dispatch #2 (the NEXT dispatch — the SAME rig, hence the SAME
      // live reader instance): the ACQUISITION re-reads the live vector
      // (the W03 guarantee — the revocation is honoured at the NEXT
      // dispatch's context acquisition).
      const seam2 = mkCaseSeam(rig, dir, { policy: POLICY_WITH_REPLY, gate: true, reader: "live", stub: stub2, delivered });
      const o2 = seam2.ingest(evt("w23-c-2", "W23-C-REQ-2"));
      await stub2.entered;
      assert.deepEqual(observed2.acquired ?? [], [], "CASE C dispatch #2: the ACQUISITION observes the EMPTY vector (the revocation is honoured at the NEXT dispatch — the W03 guarantee, unchanged)");
      stub2.release();
      const out2 = await o2;
      assert.equal(out2.ok, true, "CASE C dispatch #2: delivered (the OWN policy authorizes the reply — the missing link affects NOTHING)");
      const c1 = seam1.counters();
      const c2 = seam2.counters();
      assert.equal(c1.associationRevokedDuringTurn, 0, "CASE C dispatch #1: NO mid-turn detection (the counter stays at 0)");
      assert.equal(c2.associationRevokedDuringTurn, 0, "CASE C dispatch #2: NO mid-turn detection (the revocation landed BETWEEN the turns — the counter stays FROZEN at 0; the difference was observed at ACQUISITION, not mid-turn)");
      assert.equal(c1.deliveries + c2.deliveries, 2, "CASE C: BOTH dispatches delivered");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // ======================================================================
  // CASE D — THE GATE-ABSENT BASELINE (byte-identical): the mid-turn
  // revocation changes NOTHING when the gate is ABSENT (D1: NO reader +
  // NO gate; D2: a live reader but the gate ABSENT; D3: the gate PRESENT
  // but NO reader — INERT).
  // ======================================================================
  {
    const dir = mkdtempSync(join(tmpdir(), "oi-p19w23-d-"));
    const rig = createP19Rig({ dataDir: dir });
    try {
      rig.seedPolicy(MANU_PRINCIPAL, "operator", POLICY_WITH_REPLY, OPERATOR);
      // D1: NO live reader + NO gate (the P18 baseline — the static
      // vector is ABSENT => the FROZEN default empty vector). The
      // durable record EXISTS and IS revoked mid-turn: the baseline
      // NEVER re-reads it, so the delivery stands regardless.
      {
        const applied = applyP19Association(rig.admin, "assoc-w23-d1", MANU_PRINCIPAL, [WEBUI_PRINCIPAL], OPERATOR);
        assert.equal(applied.ok, true, "CASE D1: the association applies through the CAS chain");
        const delivered: Array<{ sendId: string; body: string }> = [];
        const observed: { acquired?: readonly PrincipalAssociation[] } = {};
        const stub = mkInFlightStub(observed);
        const seam = createP18IngressSeam({
          account: P19_RIG_ACCOUNT_WA, ownerSender: "w23-not-the-owner", ownerPolicy: { actionWhitelist: [] },
          policyDataDir: dir, preDeliveryReview: true, recipientBoundDelivery: true,
          runGovernedTurn: stub.runGovernedTurn,
          deliver: (rec) => { delivered.push({ sendId: rec.sendId, body: rec.body }); return { ok: true }; },
        });
        const oP = seam.ingest(evt("w23-d1", "W23-D1-REQ"));
        await stub.entered;
        assert.equal(observed.acquired, undefined, "CASE D1: the baseline seam carries NO associations (the FROZEN default empty vector)");
        const revoked = revokeP19Association(rig.admin, "assoc-w23-d1", OPERATOR);
        assert.equal(revoked.ok, true, "CASE D1: the revocation applies through the explicit chain (the baseline NEVER re-reads it — the delivery stands)");
        stub.release();
        const out = await oP;
        assert.equal(out.ok, true, "CASE D1: the baseline delivers (no mid-turn recheck — byte-identical)");
        const c = seam.counters();
        assert.equal(c.associationRevokedDuringTurn, 0, "CASE D1: the counter stays at 0 (the gate is ABSENT)");
        assert.equal(delivered.length, 1, "CASE D1: ONE delivery");
      }
      // D2: a LIVE reader but the gate ABSENT — the SAME mid-turn
      // revocation of case A/B: the baseline behavior stands (delivered;
      // the counter at 0). An implementation that rechecked WITHOUT the
      // gate fails here.
      {
        const applied = applyP19Association(rig.admin, "assoc-w23-d2", MANU_PRINCIPAL, [WEBUI_PRINCIPAL], OPERATOR);
        assert.equal(applied.ok, true, "CASE D2: the association applies through the CAS chain");
        const delivered: Array<{ sendId: string; body: string }> = [];
        const observed: { acquired?: readonly PrincipalAssociation[] } = {};
        const stub = mkInFlightStub(observed);
        const seam = createP18IngressSeam({
          account: P19_RIG_ACCOUNT_WA, ownerSender: "w23-not-the-owner", ownerPolicy: { actionWhitelist: [] },
          policyDataDir: dir,
          readAssociations: () => rig.readAssociations().associations,
          preDeliveryReview: true, recipientBoundDelivery: true,
          runGovernedTurn: stub.runGovernedTurn,
          deliver: (rec) => { delivered.push({ sendId: rec.sendId, body: rec.body }); return { ok: true }; },
        });
        const oP = seam.ingest(evt("w23-d2", "W23-D2-REQ"));
        await stub.entered;
        assert.ok(Array.isArray(observed.acquired) && observed.acquired.length === 1, "CASE D2: the turn acquired the ACTIVE link");
        const revoked = revokeP19Association(rig.admin, "assoc-w23-d2", OPERATOR);
        assert.equal(revoked.ok, true, "CASE D2: the revocation applies through the explicit chain");
        stub.release();
        const out = await oP;
        assert.equal(out.ok, true, "CASE D2: the baseline delivers (the gate is ABSENT — byte-identical: NO mid-turn recheck)");
        const c = seam.counters();
        assert.equal(c.associationRevokedDuringTurn, 0, "CASE D2: the counter stays at 0 (the gate is ABSENT — the recheck NEVER fires)");
        assert.equal(delivered.length, 1, "CASE D2: ONE delivery");
      }
      // D3: the gate PRESENT but NO live reader (INERT — no live source).
      {
        const applied = applyP19Association(rig.admin, "assoc-w23-d3", MANU_PRINCIPAL, [WEBUI_PRINCIPAL], OPERATOR);
        assert.equal(applied.ok, true, "CASE D3: the association applies through the CAS chain");
        const delivered: Array<{ sendId: string; body: string }> = [];
        const observed: { acquired?: readonly PrincipalAssociation[] } = {};
        const stub = mkInFlightStub(observed);
        const seam = mkCaseSeam(rig, dir, { policy: POLICY_WITH_REPLY, gate: true, reader: "absent", stub, delivered });
        const oP = seam.ingest(evt("w23-d3", "W23-D3-REQ"));
        await stub.entered;
        const revoked = revokeP19Association(rig.admin, "assoc-w23-d3", OPERATOR);
        assert.equal(revoked.ok, true, "CASE D3: the revocation applies through the explicit chain");
        stub.release();
        const out = await oP;
        assert.equal(out.ok, true, "CASE D3: the delivery stands (the recheck is INERT without a live reader)");
        const c = seam.counters();
        assert.equal(c.associationRevokedDuringTurn, 0, "CASE D3: the counter stays at 0 (INERT without a reader)");
        assert.equal(delivered.length, 1, "CASE D3: ONE delivery");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // ======================================================================
  // CASE E — P19-R07 (BC09 refinement): LO SCENARIO della direzione
  // esterna. Luca PUO chattare+rispondere in autonomia (la policy OWN
  // porta l'azione reply); un'associazione AUTORIZZATA concede
  // temporaneamente l'accesso alla memoria personale; il provider
  // ACQUISISCE quella memoria DURANTE l'inferenza (l'effetto
  // association-scoped esegue PRIMA della revoca — contatore
  // INDIPENDENTE con executionId UNICO); l'associazione e REVOCATA
  // mid-inference; Luca MANTIENE chat+reply — MA la risposta CONTENENTE
  // l'informazione dell'associazione deve ESSERE WITHHELD (rifiuto
  // PRUDENTE) ANCHE SE il principale e indipendentemente autorizzato.
  // MUTATION-CHECK: la vecchia regola LENIENT (evaluateChannelAction
  // come SOLO criterio) QUI deliverebbe => questo caso FALLISCE sotto
  // mutazione => il witness NON e vacuo.
  // ======================================================================
  {
    const dir = mkdtempSync(join(tmpdir(), "oi-p19w23-e-"));
    const rig = createP19Rig({ dataDir: dir });
    try {
      rig.seedPolicy(MANU_PRINCIPAL, "operator", POLICY_WITH_REPLY, OPERATOR);
      const { seam, outcome, delivered, observed } = await runMidTurnFlow({
        rig, dir,
        caseOptions: { policy: POLICY_WITH_REPLY, gate: true, reader: "live", prudent: true, revokedDataUsed: () => true },
        eventId: "w23-e",
        effectLabel: "w23-e-midturn-effect",
      });
      assert.ok(Array.isArray(observed.acquired) && observed.acquired.length === 1, "CASE E: the turn acquired the ACTIVE link at the context acquisition (the provider acquired the association memory UNDER the link)");
      assert.equal(outcome.ok, false, "CASE E: la risposta e WITHHELD (rifiuto PRUDENTE) ANCHE SE il principale e indipendentemente autorizzato a chat/reply");
      assert.equal(outcome.code, P18_INGRESS_CODES.ASSOCIATION_REVOKED_DURING_TURN, "CASE E: the refusal carries the EXPLICIT mid-turn association code");
      assert.equal(delivered.length, 0, "CASE E: ZERO deliveries (the response bearing the revoked association's data NEVER reaches the transport)");
      const c = seam.counters();
      assert.equal(c.associationRevokedDuringTurn, 1, "CASE E: the INDEPENDENT detection counter proves the re-read FIRED");
      assert.equal(c.preDeliveryRefusals, 1, "CASE E: the prudent refusal IS counted by the pre-delivery review");
      assert.equal(c.deliveries, 0, "CASE E: ZERO deliveries counted");
      // The INDEPENDENT invocation counter: the mid-turn acquisition
      // DID execute (the information WAS legitimately processed BEFORE
      // the revocation — the revocation erased NOTHING; it prevented
      // the NEW disclosure).
      const invs = readP19Invocations(rig.invocationsLog);
      assert.equal(invs.length, 1, "CASE E: the INDEPENDENT counter carries EXACTLY the mid-turn acquisition");
      assert.equal(invs[0].label, "w23-e-midturn-effect", "CASE E: the counter record is the mid-turn acquisition");
      assert.ok(invs[0].executionId.startsWith("p19-inv-1-"), "CASE E: the counter record carries a UNIQUE executionId");
      assert.ok(!delivered.some((d) => d.body.includes(ANSWER)), "CASE E: the generated answer NEVER reached the transport (no new disclosure)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // ======================================================================
  // CASE E2 — P19-R07: l'INCERTEZZA fallisce CLOSED. Il gate prudente
  // PRESENTE ma il segnale ASSENTE => WITHHOLD (l'incertezza NON e
  // MAI un allow silenzioso).
  // ======================================================================
  {
    const dir = mkdtempSync(join(tmpdir(), "oi-p19w23-e2-"));
    const rig = createP19Rig({ dataDir: dir });
    try {
      rig.seedPolicy(MANU_PRINCIPAL, "operator", POLICY_WITH_REPLY, OPERATOR);
      const { seam, outcome, delivered } = await runMidTurnFlow({
        rig, dir,
        caseOptions: { policy: POLICY_WITH_REPLY, gate: true, reader: "live", prudent: true },
        eventId: "w23-e2",
        effectLabel: "w23-e2-midturn-effect",
      });
      assert.equal(outcome.ok, false, "CASE E2: WITHHELD (il segnale e ASSENTE — l'incertezza NON dimostra l'indipendenza — fail closed)");
      assert.equal(outcome.code, P18_INGRESS_CODES.ASSOCIATION_REVOKED_DURING_TURN, "CASE E2: the explicit code");
      assert.equal(delivered.length, 0, "CASE E2: ZERO deliveries");
      assert.equal(seam.counters().associationRevokedDuringTurn, 1, "CASE E2: the detection counter fired");
      assert.equal(seam.counters().deliveries, 0, "CASE E2: ZERO deliveries counted");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // ======================================================================
  // CASE E3 — P19-R07: il segnale che LANCI => INCERTEZZA => WITHHOLD
  // (fail closed — un segnale malato NON degrade mai ad allow).
  // ======================================================================
  {
    const dir = mkdtempSync(join(tmpdir(), "oi-p19w23-e3-"));
    const rig = createP19Rig({ dataDir: dir });
    try {
      rig.seedPolicy(MANU_PRINCIPAL, "operator", POLICY_WITH_REPLY, OPERATOR);
      const { seam, outcome, delivered } = await runMidTurnFlow({
        rig, dir,
        caseOptions: { policy: POLICY_WITH_REPLY, gate: true, reader: "live", prudent: true, revokedDataUsed: () => { throw new Error("signal unavailable"); } },
        eventId: "w23-e3",
        effectLabel: "w23-e3-midturn-effect",
      });
      assert.equal(outcome.ok, false, "CASE E3: WITHHELD (il segnale LANCI — l'incertezza NON dimostra l'indipendenza — fail closed)");
      assert.equal(outcome.code, P18_INGRESS_CODES.ASSOCIATION_REVOKED_DURING_TURN, "CASE E3: the explicit code");
      assert.equal(delivered.length, 0, "CASE E3: ZERO deliveries");
      assert.equal(seam.counters().associationRevokedDuringTurn, 1, "CASE E3: the detection counter fired");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // ======================================================================
  // CASE F — P19-R07: il CONTROLLO POSITIVO. Una risposta
  // GENUINAMENTE INDIPENDENTE dall'associazione (il segnale riporta
  // `false` — l'informazione NON e passata attraverso il link
  // revocato) => DELIVERED. Il witness PUO fallire in ENTRAMBE le
  // direzioni (mai vacuo): un'implementazione sempre-WITHHOLD fallisce
  // QUI (cosi come la vecchia regola LENIENT fallisce sotto CASE E).
  // ======================================================================
  {
    const dir = mkdtempSync(join(tmpdir(), "oi-p19w23-f-"));
    const rig = createP19Rig({ dataDir: dir });
    try {
      rig.seedPolicy(MANU_PRINCIPAL, "operator", POLICY_WITH_REPLY, OPERATOR);
      const { seam, outcome, delivered, observed } = await runMidTurnFlow({
        rig, dir,
        caseOptions: { policy: POLICY_WITH_REPLY, gate: true, reader: "live", prudent: true, revokedDataUsed: () => false },
        eventId: "w23-f",
        effectLabel: "w23-f-midturn-effect",
      });
      assert.ok(Array.isArray(observed.acquired) && observed.acquired.length === 1, "CASE F: the turn acquired the ACTIVE link at the context acquisition");
      assert.equal(outcome.ok, true, "CASE F: la risposta GENUINAMENTE INDIPENDENTE e DELIVERED (l'indipendenza dai dati revocati e DEMOSTRATA — il segnale riporta false)");
      assert.equal(delivered.length, 1, "CASE F: EXACTLY ONE delivery");
      assert.equal(delivered[0].body, ANSWER, "CASE F: the delivered body IS the generated answer");
      const c = seam.counters();
      assert.equal(c.associationRevokedDuringTurn, 1, "CASE F: the detection counter STILL advances (the re-read FIRED — it did not blanket-deliver)");
      assert.equal(c.preDeliveryRefusals, 0, "CASE F: NO pre-delivery refusal");
      assert.equal(c.deliveries, 1, "CASE F: ONE delivery counted");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // ======================================================================
  // CASE M — THE MUTATION-SENSITIVITY CONTROL: the gate PRESENT + a
  // CACHED reader (the vector captured at acquisition — emulating the
  // REMOVED delivery-boundary re-read). The mid-turn revocation is
  // MISSED (delivered; the counter at 0): CASE A fails under that
  // mutation => the witness is NOT vacuous.
  // ======================================================================
  {
    const dir = mkdtempSync(join(tmpdir(), "oi-p19w23-m-"));
    const rig = createP19Rig({ dataDir: dir });
    try {
      rig.seedPolicy(MANU_PRINCIPAL, "operator", POLICY_WITHOUT_REPLY, OPERATOR);
      const applied = applyP19Association(rig.admin, "assoc-w23-m", MANU_PRINCIPAL, [WEBUI_PRINCIPAL], OPERATOR);
      assert.equal(applied.ok, true, "CASE M: the association applies through the CAS chain");
      // The vector captured BEFORE the turn (what a CACHED reader would
      // return forever — the delivery-boundary re-read REMOVED).
      const cached = rig.readAssociations().associations;
      assert.equal(cached.length, 1, "CASE M: the cached capture carries the ACTIVE link");
      const delivered: Array<{ sendId: string; body: string }> = [];
      const observed: { acquired?: readonly PrincipalAssociation[] } = {};
      const stub = mkInFlightStub(observed);
      const seam = mkCaseSeam(rig, dir, { policy: POLICY_WITHOUT_REPLY, gate: true, reader: "cached", cachedVector: cached, stub, delivered });
      const oP = seam.ingest(evt("w23-m", "W23-M-REQ"));
      await stub.entered;
      const revoked = revokeP19Association(rig.admin, "assoc-w23-m", OPERATOR);
      assert.equal(revoked.ok, true, "CASE M: the revocation applies through the explicit chain (the tombstone LANDS on disk — the cached reader simply never re-reads it)");
      stub.release();
      const out = await oP;
      assert.equal(out.ok, true, "CASE M (the mutation emulation): the CACHED reader MISSES the mid-turn revocation => the delivery stands (this is what the REMOVED re-read would do — CASE A fails under this mutation)");
      const c = seam.counters();
      assert.equal(c.associationRevokedDuringTurn, 0, "CASE M: the counter stays at 0 (the re-read NEVER fired — the detection is the re-read, not the tombstone)");
      assert.equal(delivered.length, 1, "CASE M: ONE delivery (the mutation's blind spot)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // The INDEPENDENT counter discipline holds across the WHOLE witness:
  // every invocation-log line PARSES with a UNIQUE executionId (the
  // rig's reader THROWS on a partial line — asserted per case above).
}

test("P19-R03-W23: REVOCATION DURING PROCESSING (REV-G-001-76 / BC09, P0) — the MID-TURN ASSOCIATION RE-EVALUATION: a link ACTIVE at the context acquisition REVOKED during the in-flight turn => the delivery is WITHHELD with the EXPLICIT code P18-INGRESS-ASSOCIATION-REVOKED-DURING-TURN (the INDEPENDENT counter associationRevokedDuringTurn proves the re-read fired) UNLESS the reply is independently authorized through the principal's OWN binding/policy (the FROZEN evaluateChannelAction re-evaluated with the CURRENT vector => DELIVERED); the BETWEEN-turns guarantee is unchanged (the revocation honoured at the NEXT dispatch's acquisition — the counter stays at 0); the GATE-ABSENT baseline is byte-identical (NO reader / gate ABSENT / INERT => ZERO behaviour change); the mutation-sensitivity control (the CACHED reader misses the mid-turn revocation) proves the witness is NOT vacuous — P19-R07 (verdetto REV-G-001-77, RAFFINAMENTO BC09): la regola RAFFINATA PRUDENTE (revoca mid-turn + risposta che usa i dati del link revocato => WITHHELD come RIFIUTO PRUDENTE a meno che l INDIPENDENZA non sia DEMOSTRATA dal segnale revokedDataUsed — SOLO un false ESPlicito; ASSENTE / LANCI / altro => INCERTEZZA => WITHHOLD fail-closed; NESSUNA seconda inferenza): CASE E lo scenario della direzione esterna (WITHHELD anche se il principale e indipendentemente autorizzato — la vecchia regola LENIENT deliverebbe => FALLISCE sotto mutazione), E2/E3 incertezza fail-closed, F controllo positivo (risposta GENUINAMENTE INDIPENDENTE => DELIVERED); ENTRAMBE le nuove opzioni ASSENTI => la baseline R03/P18 resta byte-identica", async () => {
  await main();
});
