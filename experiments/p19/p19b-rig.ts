/**
 * G001-P19-B (verdict REV-G-001-78 §5 — CROSS-DEVICE WORK CONTINUITY) —
 * THE SHARED WITNESS RIG (EXPERIMENTAL, OFFLINE — the P19-B witnesses
 * W01/W02 ride it; the rig is NOT a suite — it carries NO manifest entry).
 *
 * THE COMPOSITION THE WITNESS OBSERVES (REUSE-FIRST — every primitive is
 * REUSED, NEVER modified):
 *   1. packages/gateway/src/p19-continuity.ts — the ADDITIVE, GATED
 *      continuity layer (the gate ABSENT/false => byte-identical baseline);
 *   2. the B-003 contracts + MissionJournal (the durable mission state —
 *      REUSED through the layer);
 *   3. OrdisDelegation (FROZEN — the governed delegation admission + the
 *      EXCLUSIVE launch seam, REUSED through the layer);
 *   4. the FROZEN governed device surface (ordis-device-surface —
 *      GovernedDeviceRegistry over the EXISTING PairingStore / Registry /
 *      GrantsStore: the "secondo dispositivo autorizzato" model — use-time
 *      admission refuses a REVOKED device INCLUDING from open connections);
 *   5. the CONTROLLED P18 TRANSPORT DOUBLE (experiments/whatsapp/
 *      p18-transport.ts — the SYNTHETIC WhatsApp surface: 5-state machine,
 *      synthetic QR, NO Baileys / NO network / NO real WhatsApp).
 *
 * THE SURFACES:
 *   - the PC surface (the origin host-authenticated context);
 *   - the SYNTHETIC WhatsApp surface (the controlled transport double —
 *     "stato: <missionId>" is a STATUS consultation and NEVER a mission);
 *   - the device surfaces (the governed device registry).
 *
 * OFFLINE: synthetic identities; NO real communication.
 * real_platform_validation: NOT_PERFORMED.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Registry, PairingStore, GrantsStore } from "../../packages/core/src/index.ts";
import { GovernedDeviceRegistry } from "../../packages/gateway/src/ordis-device-surface.ts";
import { createP19Continuity } from "../../packages/gateway/src/p19-continuity.ts";
import type { P19BContinuity, P19BContinuityOptions, P19BStartInput, P19BWorkItem } from "../../packages/gateway/src/p19-continuity.ts";
import { createP18Transport } from "../whatsapp/p18-transport.ts";
import type { P18Transport, P18InboundEvent, P18OutboundRecord } from "../whatsapp/p18-transport.ts";

// ===========================================================================
// The synthetic host-derived identities (OFFLINE — synthetic ONLY).
// ===========================================================================

/** The origin context (the PC): the FULL authority ceiling. */
export const P19B_MANU_PC = "p19b-manu-pc";
/** The SECOND authorized device context (the SAME person, LESS authority —
 *  a continuation from it can NEVER expand the ceiling). */
export const P19B_MANU_DEV2 = "p19b-manu-dev2";
/** An OUTSIDE principal (NO authority — every operation FAILS CLOSED). */
export const P19B_STRANGER = "p19b-stranger";

export const P19B_CEILINGS: Record<string, readonly string[] | null> = {
  [P19B_MANU_PC]: ["fs.read", "fs.write"],
  [P19B_MANU_DEV2]: ["fs.read"],
  [P19B_STRANGER]: null,
};

/** The synthetic WhatsApp account of the person (the transport pin). */
export const P19B_WA_ACCOUNT = "393337770001@s.whatsapp.net";
/** The host-verified sender of the synthetic WhatsApp surface. */
export const P19B_WA_SENDER = P19B_WA_ACCOUNT;
/** The bound operator identity (the durable `resumed` record carries it). */
export const P19B_OPERATOR = "p19b-manu-op";

/** The first-result work item (the mission's initial governed work). */
export const P19B_FIRST_WORK: readonly P19BWorkItem[] = [
  { toolName: "collect", args: { phase: "first" }, capability: "fs.read", effectClass: "non_idempotent", workUnitId: "wu-first", resultLabel: "first-result" },
];
/** The continuation work items (each continuation carries NEW, distinct
 *  work — a REPEAT of a settled effect is refused by the B-003 gate). */
export const p19bContinuationWork = (n: number): readonly P19BWorkItem[] => [
  { toolName: "continue", args: { phase: String(n) }, capability: "fs.read", effectClass: "non_idempotent", workUnitId: "wu-cont-" + String(n), resultLabel: "continuation-result-" + String(n) },
];

// ===========================================================================
// The durable operator authority (the journal's authorityFor provider —
// B-N06: the resume REQUIRES an explicit authenticated check; the
// revocations are DURABLE — a restart re-reads them).
// ===========================================================================

export interface P19BOperatorAuthority {
  readonly revocationFile: string;
  isAuthorized(operator: string): boolean;
  revoke(operator: string): void;
  revoked(): readonly string[];
}

export function createP19BOperatorAuthority(dataDir: string, operators: readonly string[]): P19BOperatorAuthority {
  const revocationFile = join(dataDir, "p19b-operator-revocations.jsonl");
  const granted = new Set(operators);
  const readRevoked = (): string[] => {
    if (!existsSync(revocationFile)) return [];
    return readFileSync(revocationFile, "utf8")
      .split("\n")
      .filter((l) => l.trim().length > 0)
      .map((l) => {
        const rec = JSON.parse(l) as { operator?: unknown };
        if (typeof rec.operator !== "string" || rec.operator.length === 0) throw new Error("corrupt revocation record");
        return rec.operator;
      });
  };
  return {
    revocationFile,
    isAuthorized: (operator) => {
      // The revocation set is re-read at EVERY call (never cached).
      if (readRevoked().includes(operator)) return false;
      return granted.has(operator);
    },
    revoke: (operator) => {
      appendFileSync(revocationFile, JSON.stringify({ operator, at: Date.now() }) + "\n", { mode: 0o600 });
    },
    revoked: () => readRevoked(),
  };
}

// ===========================================================================
// The rig
// ===========================================================================

export interface P19BRigOptions {
  dataDir: string;
  now?: () => number;
}

export interface P19BRig {
  readonly dataDir: string;
  readonly now: () => number;
  /** The EXISTING device primitives (REUSED — NO second store). */
  readonly pairing: PairingStore;
  readonly registry: Registry;
  readonly grants: GrantsStore;
  /** The FROZEN governed device surface (use-time admission). */
  readonly gov: GovernedDeviceRegistry;
  /** The origin device id (the PC). */
  readonly devicePc: string;
  /** The SECOND authorized device id. */
  readonly deviceSecond: string;
  /** The durable operator authority (the journal's authorityFor provider). */
  readonly operators: P19BOperatorAuthority;
  /** The CURRENT authority ceilings (mutable — the witness shrinks /
   *  revokes them to demonstrate the shrink-only discipline). */
  readonly ceilings: Map<string, readonly string[] | null>;
  /** Build a continuity layer over the SAME dataDir (the gate flag is a
   *  construction option — ABSENT/false => byte-identical baseline). */
  makeLayer(opts?: { enabled?: boolean; withDevices?: boolean; noOperatorAuthority?: boolean }): P19BContinuity;
  /** The controlled P18 transport double (the SYNTHETIC WhatsApp surface). */
  readonly transport: P18Transport;
  /** Pair + connect the synthetic surface (synthetic QR; NO network). */
  pairTransport(): Promise<void>;
  /** Emit a "stato: <missionId>" STATUS event through the synthetic
   *  surface and return the delivery the handler produced. */
  statusViaSurface(eventId: string, missionId: string): { delivered: P18OutboundRecord | null; reply: unknown };
  /** Emit a "continua: <missionId>" EXPLICIT continuation event through
   *  the synthetic surface (the SECOND device context + device binding). */
  continuationViaSurface(eventId: string, missionId: string, work: readonly P19BWorkItem[]): { delivered: P18OutboundRecord | null; reply: unknown };
  /** The deliveries observed on the synthetic surface. */
  deliveries(): readonly P18OutboundRecord[];
  /** The journal line count (the "status does NOT create a mission"
   *  proof — the durable bytes NEVER change through a status query). */
  journalLineCount(): number;
}

export function createP19BRig(opts: P19BRigOptions): P19BRig {
  const { dataDir } = opts;
  const now = opts.now ?? (() => Date.now());
  mkdirSync(dataDir, { recursive: true });
  // The EXISTING device primitives (REUSED — a second store is FORBIDDEN).
  const pairing = new PairingStore(dataDir);
  const registry = new Registry();
  const grants = new GrantsStore(dataDir);
  const gov = new GovernedDeviceRegistry({ pairing, registry, grants, audit: () => { /* sink */ } });
  // Pair the TWO devices through the REAL PairingStore primitives.
  const pairDevice = (name: string): string => {
    const code = pairing.createCode({ kind: "remote", scopes: ["read"] });
    const out = pairing.redeem(code.code, name);
    return out.device.id;
  };
  const devicePc = pairDevice("p19b-device-pc");
  const deviceSecond = pairDevice("p19b-device-second");
  const operators = createP19BOperatorAuthority(dataDir, [P19B_OPERATOR]);
  const ceilings = new Map<string, readonly string[] | null>(Object.entries(P19B_CEILINGS));

  let layer: P19BContinuity | null = null;
  const makeLayer = (o: { enabled?: boolean; withDevices?: boolean; noOperatorAuthority?: boolean } = {}): P19BContinuity => {
    const enabled = o.enabled === true;
    const options: P19BContinuityOptions = {
      enabled,
      dataDir,
      assistantId: "p19b-assistant",
      now,
      authorityCeilingFor: (pid) => (ceilings.has(pid) ? ceilings.get(pid)! : null),
      resolveOwnerRef: (pid) => ({ technicalPrincipalId: "tp-" + pid, logicalOwner: pid }),
      ...(o.withDevices === false ? {} : { deviceRegistry: gov }),
    };
    if (o.noOperatorAuthority !== true) {
      // The journal's authority provider: the MISSION-level re-acquisition
      // (dispatchIntent calls it WITHOUT an operator binding) passes; the
      // OPERATOR-bound check (the durable resume carries the bound
      // operatorId) is evaluated against the durable operator set.
      options.operatorAuthorityFor = (_missionId, operatorId) => {
        const op = typeof operatorId === "string" ? operatorId : "";
        if (op.length === 0) return true;
        return operators.isAuthorized(op);
      };
    }
    const built = createP19Continuity(options);
    // The SYNTHETIC surface is wired to the CURRENT layer (the witness
    // rebuilds it across the restarts; the handler observes the LATEST).
    layer = built;
    return built;
  };

  // ---- the SYNTHETIC WhatsApp surface (the controlled transport double) --
  const transport = createP18Transport({
    account: P19B_WA_ACCOUNT,
    stateDir: join(dataDir, "wa-state"),
    authorizedInterlocutors: [P19B_WA_SENDER],
    now,
  });
  const sendIdFor = (eventId: string): string => "p19b-send-" + eventId;

  transport.onInbound((event: P18InboundEvent) => {
    const text = String(event.text ?? "");
    if (!layer) return; // no layer wired => NOTHING happens (byte-identical)
    if (text.startsWith("stato:")) {
      // A STATUS consultation — NEVER a mission, NEVER an effect.
      const missionId = text.slice("stato:".length).trim();
      const res = layer.consultStatus(missionId, P19B_MANU_PC);
      const body = res.ok
        ? "stato missione " + res.value.missionId + ": " + String(res.value.status ?? "assente") + " epoch=" + String(res.value.resumeEpoch) + " effects=" + String(res.value.dispatches.length)
        : "consultazione rifiutata: " + res.code;
      transport.send({ sendId: sendIdFor(event.eventId), missionId: missionId || "none", body, recipient: P19B_WA_SENDER, account: P19B_WA_ACCOUNT, conversation: event.chat });
      return;
    }
    if (text.startsWith("continua:")) {
      // An EXPLICIT continuation request through the surface (the SECOND
      // authorized device context + the device binding — the shrink-only
      // ceiling applies; the device admission is use-time).
      const missionId = text.slice("continua:".length).trim();
      const res = layer.requestContinuation({
        missionId,
        operatorId: P19B_OPERATOR,
        requestingPrincipalId: P19B_MANU_DEV2,
        deviceId: deviceSecond,
        work: [
          { toolName: "continue", args: { phase: "surface-" + event.eventId }, capability: "fs.read", effectClass: "non_idempotent", resultLabel: "surface-continuation" },
        ],
      });
      const body = res.ok
        ? "prosecuzione esplicita: epoch=" + String(res.resumeEpoch) + " eseguiti=" + String(res.executed)
        : "prosecuzione rifiutata: " + res.code;
      transport.send({ sendId: sendIdFor(event.eventId), missionId, body, recipient: P19B_WA_SENDER, account: P19B_WA_ACCOUNT, conversation: event.chat });
      return;
    }
    // An UNCLASSIFIED request NEVER creates a mission (the critical
    // direction: a simple update request is NOT a continuation).
    transport.send({ sendId: sendIdFor(event.eventId), missionId: "none", body: "richiesta non classificata — NESSUNA missione creata", recipient: P19B_WA_SENDER, account: P19B_WA_ACCOUNT, conversation: event.chat });
  });

  const emit = (eventId: string, text: string): void => {
    const res = transport.receive({
      eventId,
      sender: P19B_WA_SENDER,
      chat: P19B_WA_ACCOUNT,
      text,
      isGroup: false,
      conversationKind: "private",
    });
    if (!res.ok) throw new Error("p19b-rig: the transport refused the event: " + String(res.code ?? ""));
  };

  const journalLineCount = (): number => {
    const p = join(dataDir, "missions", "journal.jsonl");
    if (!existsSync(p)) return 0;
    return readFileSync(p, "utf8").split("\n").filter((l) => l.trim().length > 0).length;
  };

  return {
    dataDir,
    now,
    pairing,
    registry,
    grants,
    gov,
    devicePc,
    deviceSecond,
    operators,
    ceilings,
    makeLayer,
    transport,
    pairTransport: async () => {
      const begin = transport.beginPairing();
      if (!begin.ok || !begin.qr || !begin.qr.startsWith("OI-P18-SYNTHETIC-QR:")) {
        throw new Error("p19b-rig: the synthetic QR was NOT displayed: " + String(begin.code ?? ""));
      }
      const done = await transport.completePairing();
      if (!done.ok) throw new Error("p19b-rig: the pairing did NOT complete: " + String(done.code ?? ""));
    },
    statusViaSurface: (eventId, missionId) => {
      const before = transport.deliveryRecords().length;
      emit(eventId, "stato: " + missionId);
      const records = transport.deliveryRecords();
      const delivered = records.length > before ? records[records.length - 1] : null;
      let reply: unknown = null;
      try { reply = JSON.parse(String(delivered?.body ?? "")); } catch { reply = delivered?.body ?? null; }
      return { delivered, reply };
    },
    continuationViaSurface: (eventId, missionId, _work) => {
      void _work;
      const before = transport.deliveryRecords().length;
      emit(eventId, "continua: " + missionId);
      const records = transport.deliveryRecords();
      const delivered = records.length > before ? records[records.length - 1] : null;
      let reply: unknown = null;
      try { reply = JSON.parse(String(delivered?.body ?? "")); } catch { reply = delivered?.body ?? null; }
      return { delivered, reply };
    },
    deliveries: () => transport.deliveryRecords(),
    journalLineCount,
  };
}

/** Wait (bounded) until the predicate holds over the layer status. */
export async function waitForStatus(
  layer: P19BContinuity,
  missionId: string,
  caller: string,
  pred: (view: import("../../packages/gateway/src/p19-continuity.ts").P19BStatusView) => boolean,
  timeoutMs = 10000,
): Promise<import("../../packages/gateway/src/p19-continuity.ts").P19BStatusView> {
  const t0 = Date.now();
  for (;;) {
    const res = layer.consultStatus(missionId, caller);
    if (res.ok && pred(res.value)) return res.value;
    if (Date.now() - t0 >= timeoutMs) {
      throw new Error("p19b-rig: the status predicate did NOT hold within " + String(timeoutMs) + "ms (last: " + (res.ok ? res.value.status : res.code) + ")");
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}
