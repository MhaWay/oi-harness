/**
 * G001-P18-B — OFFLINE WHATSAPP QR TRANSPORT FOUNDATION (CONTROLLED
 * TRANSPORT DOUBLE; EXPERIMENTAL, OFFLINE, ADDITIVE + GATED).
 *
 * The transport is a CONTROLLED TRANSPORT DOUBLE: synthetic socket
 * events only; NO network; the WhatsApp client library (Baileys) is
 * NEVER imported and NEVER installed. It BUILDS ON the EXISTING P16-C
 * host foundation (host-lifecycle.ts — the pinned account, the
 * 0o700/0o600 key store, the serialized creds writer, the LOCAL-only QR
 * renderer) and adds the P18 state machine, the synthetic QR pairing
 * flow, the synthetic session persistence, the controlled (bounded)
 * reconnection and the explicit disassociation.
 *
 * SEAM DISCIPLINE: the transport is constructed ONLY behind an explicit
 * opt-in (the gateway gate `whatsappTransport`; see gateway.ts).
 * ABSENT => ZERO behaviour change (the production baseline stands
 * byte-identically). PRESENT => additive, reversible, fail-closed.
 *
 * STATE MACHINE (the states the contract specifies):
 *  - disconnected   "Non collegato"                        (initial)
 *  - pairing        "Associazione — QR mostrato"           (QR shown)
 *  - connected      "Connesso"                             (linked)
 *  - suspended      temporary suspension, credentials KEPT
 *  - disassociated  permanent, keys DELETED (no implicit reconnect)
 *
 * SYNTHETIC QR ONLY: the pairing QR payload is a DETERMINISTIC FAKE
 * payload that is UNUSABLE for real association (it carries the
 * explicit SYNTHETIC marker and is NEVER a real WhatsApp ref). There is
 * NO real communication anywhere in this module.
 *
 * Node --experimental-strip-types: NO enums, NO namespaces, NO
 * constructor parameter properties. EXPERIMENTAL ONLY — never imported
 * by the gateway production path.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import {
  HostKeyStore,
  HostLifecycleError,
  createLocalQrRenderer,
  createSerializedCredsWriter,
  pinExpectedAccount,
} from "./host-lifecycle.ts";

// --------------------------------------------------------------------------
// Transport states + the WebUI state labels
// --------------------------------------------------------------------------

/** The five transport states (the contract's state machine). */
export const P18_TRANSPORT_STATES = {
  DISCONNECTED: "disconnected",
  PAIRING: "pairing",
  CONNECTED: "connected",
  SUSPENDED: "suspended",
  DISASSOCIATED: "disassociated",
} as const;

export type P18TransportState = (typeof P18_TRANSPORT_STATES)[keyof typeof P18_TRANSPORT_STATES];

/** The state labels (Italian, as the contract specifies). */
export const P18_STATE_LABELS: Record<P18TransportState, string> = {
  disconnected: "Non collegato",
  pairing: "Associazione — QR mostrato",
  connected: "Connesso",
  suspended: "Sospensione temporanea (credenziali conservate)",
  disassociated: "Disassociato (definitivo — chiavi eliminate)",
};

/** The explicit refusal / transition codes (every outcome is explicit —
 *  silent failure is forbidden). */
export const P18_TRANSPORT_CODES = {
  INVALID_STATE: "P18-TRANSPORT-INVALID-STATE",
  NO_QR_DISPLAYED: "P18-TRANSPORT-NO-QR-DISPLAYED",
  QR_NOT_SYNTHETIC: "P18-TRANSPORT-QR-NOT-SYNTHETIC",
  CREDS_ABSENT: "P18-TRANSPORT-CREDS-ABSENT",
  CREDS_CORRUPT: "P18-TRANSPORT-CREDS-CORRUPT",
  RECONNECT_BUDGET_EXHAUSTED: "P18-TRANSPORT-RECONNECT-BUDGET-EXHAUSTED",
  DISASSOCIATED_NO_RECONNECT: "P18-TRANSPORT-DISSOCIATED-NO-RECONNECT",
  SESSION_ABSENT: "P18-TRANSPORT-SESSION-ABSENT",
  SESSION_CORRUPT: "P18-TRANSPORT-SESSION-CORRUPT",
  DUPLICATE_EVENT: "P18-TRANSPORT-DUPLICATE-EVENT",
  /** P18-R03: the AUTHORITATIVE (durable) dedup hit — the event identity
   *  was already durably persisted (the E001 lifecycle / event-log dedup
   *  gate); the in-process Set is only the local optimization. */
  DUPLICATE_EVENT_DURABLE: "P18-TRANSPORT-DUPLICATE-EVENT-DURABLE",
  /** P18-R03: the durable dedup seam FAILED / returned an invalid decision
   *  — FAIL CLOSED (no mission on dedup uncertainty; never a silent pass). */
  DURABLE_DEDUP_FAILED: "P18-TRANSPORT-DURABLE-DEDUP-FAILED",
  /** P18-R05: the event belongs to a PREVIOUS connection GENERATION —
   *  a stale echo / a stale sync from a dead connection is REFUSED (the
   *  current connection NEVER inherits authority from the past). */
  STALE_GENERATION: "P18-TRANSPORT-STALE-GENERATION",
  /** P18-R04: the outbound ledger is UNREADABLE / CORRUPT — the affected
   *  new deliveries are REFUSED (fail closed; UNREADABLE ≠ ABSENT; the
   *  corrupt bytes are NEVER overwritten — NO silent zeroing). */
  OUTBOX_LEDGER_UNREADABLE: "P18-TRANSPORT-OUTBOX-LEDGER-UNREADABLE",
  /** P18-R04: the outbound ledger REFUSED the operation (an invalid state
   *  transition / a live exclusive claim / a missing destination — fail
   *  closed; explicit, never silent). */
  OUTBOX_LEDGER_REFUSED: "P18-TRANSPORT-OUTBOX-LEDGER-REFUSED",
  /** P18-R08: the gated requireRecipientBinding is PRESENT and the record
   *  is MISSING a recipient dimension (recipient / account / conversation)
   *  — the send is REFUSED fail-closed (an unaddressed reply NEVER leaves
   *  the boundary). */
  RECIPIENT_BINDING_REQUIRED: "P18-TRANSPORT-RECIPIENT-BINDING-REQUIRED",
  /** P18-R11 (REV-G-001-70, P18-BC10): the gated generationEnforcement
   *  is PRESENT and the event carries NO numeric generation — the event
   *  is REFUSED fail-closed (in the adoptable governed profile the
   *  verifiable generation is MANDATORY; generation-agnostic events stand
   *  ONLY in the declared legacy path). */
  GENERATION_REQUIRED: "P18-TRANSPORT-GENERATION-REQUIRED",
  /** P18-R11: the persisted generation state is CORRUPT (the file is
   *  present but unreadable / invalid) — the transport NEVER fabricates a
   *  generation (NO elevation): the pairing is REFUSED fail-closed. */
  GENERATION_STATE_CORRUPT: "P18-TRANSPORT-GENERATION-STATE-CORRUPT",
  /** P18-R11: the generation persistence FAILED — the new connection is
   *  NOT operationally published until the state is safe (the pairing
   *  completion is REFUSED fail-closed; a best-effort write is NEVER
   *  sufficient in the adoptable governed profile). */
  GENERATION_PERSIST_FAILED: "P18-TRANSPORT-GENERATION-PERSIST-FAILED",
  NO_BLIND_REPLAY: "P18-TRANSPORT-NO-BLIND-REPLAY",
  E001_GROUP_REFUSED: "P18-E001-GROUP-REFUSED",
  E001_PUBLIC_REFUSED: "P18-E001-PUBLIC-REFUSED",
  E001_UNKNOWN_REFUSED: "P18-E001-UNKNOWN-REFUSED",
} as const;

/** The synthetic QR marker: a synthetic payload ALWAYS carries this
 *  explicit prefix so it can NEVER be mistaken for (or used as) a real
 *  WhatsApp association reference. */
export const SYNTHETIC_QR_MARKER = "OI-P18-SYNTHETIC-QR";

/** A synthetic QR payload (deterministic; UNUSABLE for real
 *  association). `seed` makes the payload deterministic for a given
 *  pairing attempt; the marker + a digest keep it obviously synthetic. */
export function createSyntheticQrPayload(seed: string): { payload: string; synthetic: true } {
  const digest = createHash("sha256").update(String(seed)).digest("hex").slice(0, 32);
  return { payload: SYNTHETIC_QR_MARKER + ":" + digest, synthetic: true };
}

/** Whether a payload is the synthetic double (NEVER a real ref). */
export function isSyntheticQrPayload(payload: unknown): boolean {
  return typeof payload === "string" && payload.startsWith(SYNTHETIC_QR_MARKER + ":");
}

// --------------------------------------------------------------------------
// The TransportStatus projection (the WebUI surface)
// --------------------------------------------------------------------------

/** The READ-ONLY transport status projection for the WebUI. It NEVER
 *  carries credentials, raw QR payloads or message content. */
export interface TransportStatus {
  state: P18TransportState;
  stateLabel: string;
  /** The masked linked-account JID (NEVER the full JID). */
  maskedAccount: string;
  /** Whether the last sync/credential verification succeeded. */
  lastSyncVerified: boolean;
  /** The host-maintained authorized interlocutor JIDs (the whitelist). */
  authorizedInterlocutors: readonly string[];
  /** P18-UI03 (REV-G-001-69 refinements): the ACTUAL last-sync time
   *  (the epoch millis of the last verified sync/credential
   *  verification) — ABSENT/null => the ordinary surface shows
   *  "Orario non disponibile" (NEVER a fabricated time). ADDITIVE. */
  lastSyncAt: number | null;
  /** P18-UI05: the LAST VERIFIED ERROR (the explicit code of the last
   *  failed credential/session operation — the derivation source for
   *  "Sessione scaduta" / "Errore di autenticazione" / "Credenziali non
   *  utilizzabili"; null => no error on record). ADDITIVE. */
  lastError: string | null;
  /** P18-UI05: the bounded-reconnect attempts on record (the derivation
   *  source for the "Riconnessione" state — the UI NEVER extends the
   *  internal state machine). ADDITIVE. */
  reconnectAttempts: number;
}

/** Mask an account JID for display (keep the domain, mask the local
 *  part). A malformed/absent account masks to "***". */
export function maskAccountJid(account: string): string {
  if (typeof account !== "string" || !account.includes("@")) return "***";
  const at = account.indexOf("@");
  const local = account.slice(0, at);
  const domain = account.slice(at + 1);
  if (!local || !domain) return "***";
  return local.slice(0, 2) + "***@" + domain;
}

// --------------------------------------------------------------------------
// The synthetic session state file (under the temp dir)
// --------------------------------------------------------------------------

interface SessionState {
  state: P18TransportState;
  account: string;
  pairedAt: number;
  lastSyncVerified: boolean;
  generation: number;
}

// --------------------------------------------------------------------------
// The controlled transport double
// --------------------------------------------------------------------------

export interface P18TransportOptions {
  /** The pinned linked-account JID (validated BEFORE any pairing). */
  account: string;
  /** The temp state directory (the key store + the session file live
   *  here). REQUIRED — a transport NEVER writes outside it. */
  stateDir: string;
  /** The host-maintained authorized interlocutor whitelist (the
   *  projection surface). ABSENT/empty => the projection carries NONE
   *  (an empty whitelist authorizes NOTHING — fail closed). */
  authorizedInterlocutors?: readonly string[];
  /** Bounded reconnect budget (default 3). */
  maxReconnects?: number;
  /** Test seam: clock (default Date.now). */
  now?: () => number;
  /** The deterministic synthetic-QR seed (default: account). */
  syntheticSeed?: string;
  /** P18-R03 (REV-G-001-68, P18-BC03, P0): the E001 DURABLE DEDUP seam —
   *  the AUTHORITATIVE persistent source. The in-memory Set (seenEventIds)
   *  REMAINS the LOCAL optimization; the authoritative source is the
   *  injected durable port (the E001 durable inbound lifecycle over the
   *  PresenceEventLog dedup identity — REUSED, never a second one). The
   *  dedup key considers the TRANSPORT namespace + the ACCOUNT + the
   *  STABLE MESSAGE identifier + the CONVERSATION dimensions (two
   *  distinct events with the same local identifier belonging to
   *  different accounts NEVER collide improperly). ABSENT => the
   *  in-memory Set stands alone (the experimental baseline; the Set
   *  loses its content at a restart). PRESENT => EVERY receive() rides
   *  the durable seam: a durable dedup HIT NEVER re-acquires (NO second
   *  mission, E-CE07); a FAILED / invalid dedup decision FAILS CLOSED
   *  (no mission on dedup uncertainty — never a silent pass). */
  durableDedup?: P18DurableDedupPort;
  /** P18-R04 (REV-G-001-68, P18-BC04, P0): the E001 OUTBOUND LEDGER seam —
   *  the EXISTING E001 outbound correlation ledger (OutboundCorrelationLedger)
   *  REUSED as the AUTHORITATIVE durable outbox. UNREADABLE ≠ ABSENT: an
   *  unreadable/corrupt ledger REFUSES the affected new deliveries (fail
   *  closed; the corrupt bytes are NEVER overwritten — NO silent
   *  zeroing). ABSENT => the in-file outbox (p18-outbox.json) stands alone
   *  (the experimental baseline — W12 stands byte-identically). PRESENT =>
   *  the send/ack/recover/resend paths ride the ledger (the intent
   *  persisted BEFORE the send; the EXCLUSIVE dispatch claim; the
   *  acknowledgement reachable ONLY through correlated evidence). */
  outboundLedger?: P18OutboundLedgerPort;
  /** P18-R04: the runtime-verified delivery destination (E-CE10 — the
   *  ledger reservation REFUSES an empty destination). REQUIRED when
   *  outboundLedger is PRESENT (fail closed otherwise). */
  outboundDestination?: string;
  /** P18-R08 (ADDITIVE, GATED): the recipient-bound delivery boundary.
   *  ABSENT => the baseline stands (a send without recipient dimensions is
   *  recorded with empty recipient fields — byte-identical). PRESENT (true)
   *  => EVERY send MUST carry the recipient contract dimensions
   *  (recipient + account + conversation): a record MISSING any dimension
   *  is REFUSED fail-closed (RECIPIENT_BINDING_REQUIRED). */
  requireRecipientBinding?: boolean;
  /** P18-R11 (ADDITIVE, GATED): the STRICT generation discipline (the
   *  adoptable governed profile). ABSENT => the experimental legacy path
   *  stands byte-identically (the generation check applies ONLY when
   *  ev.generation is numeric; the generation persistence is
   *  best-effort). PRESENT (true) => (1) the generation check is
   *  MANDATORY: an event with NO numeric generation is REFUSED
   *  (GENERATION_REQUIRED); (2) a CORRUPT persisted generation state is
   *  NEVER silently replaced by a fabricated generation (the pairing is
   *  REFUSED — GENERATION_STATE_CORRUPT: NO elevation); (3) a FAILED
   *  generation persistence leaves the new connection NOT
   *  operationally published (GENERATION_PERSIST_FAILED). */
  generationEnforcement?: boolean;
}

/** The durable delivery state the ledger port surfaces to the transport. */
export interface P18OutboundLedgerState {
  deliveryId: string;
  /** The delivery state (the E001 vocabulary: delivery_reserved / sent /
   *  acknowledged / delivery_uncertain). */
  state: string;
  /** Whether the record carries transport evidence (a platform/transport
   *  acceptance — NOT a user read). */
  hasTransportEvidence: boolean;
}

/** The E001 outbound ledger port (the witness wires the ACTUAL
 *  OutboundCorrelationLedger through it — REUSED, never a second ledger).
 *  EVERY method THROWS on an unreadable/corrupt ledger (fail closed —
 *  NEVER a silent zeroing; the caller surfaces the explicit refusal). */
export interface P18OutboundLedgerPort {
  /** The durable reservation (the intent persisted BEFORE the send; the
   *  EXCLUSIVE dispatch claim — E-W05). The port resolves the sendId to
   *  the durable delivery identity. */
  reserve(sendId: string, record: P18OutboundRecord, destination: string): void;
  /** Settle the delivery (the transport acceptance WITH evidence — the
   *  send performed). An INVALID state transition THROWS. */
  dispatch(sendId: string, record: P18OutboundRecord): void;
  /** The acknowledgement — reachable ONLY through the ledger's
   *  observation gate (a confirmation without correlated evidence
   *  REFUSES). */
  acknowledge(sendId: string): void;
  /** The explicit uncertainty (the reconciliation / intervention path). */
  markUncertain(sendId: string, reason: string): void;
  /** The durable state for a sendId (null => none). */
  state(sendId: string): P18OutboundLedgerState | null;
  /** The recovery probe: loads the durable ledger. THROWS on an
   *  unreadable/corrupt ledger (fail closed — NEVER treated as absent). */
  load(): void;
  /** All durable delivery states (deterministic order). THROWS on an
   *  unreadable/corrupt ledger. */
  list(): P18OutboundLedgerState[];
}

/** The durable dedup input the transport hands to the E001 seam. */
export interface P18DurableDedupInput {
  /** The full dedup key (transport namespace + account + conversation +
   *  the stable message identifier). */
  dedupKey: string;
  /** The stable message identifier (the local event id). */
  eventId: string;
  /** The transport-namespace account. */
  account: string;
  /** The conversation dimension. */
  conversation: string;
  /** The host-verified sender. */
  sender: string;
}

/** The E001 durable dedup port (the witness wires the ACTUAL InboundLifecycle.ingest through it — the lifecycle REUSED, never re-implemented). */
export interface P18DurableDedupPort {
  /** The durable dedup decision: duplicate=true when the event identity
   *  was ALREADY durably persisted (a retransmission — E-CE07: NO second
   *  mission). */
  ingest(input: P18DurableDedupInput): { duplicate: boolean };
}

export interface P18InboundEvent {
  eventId: string;
  /** P18-R05 (ADDITIVE, OPTIONAL): the connection GENERATION the event
   *  belongs to. An event tagged with a PREVIOUS generation is REFUSED
   *  (a stale echo / stale sync never acquires). ABSENT => the event is
   *  generation-agnostic (the experimental baseline). */
  generation?: number;
  /** The host-verified sender JID (transport metadata; NEVER content). */
  sender: string;
  /** The host-verified conversation JID. */
  chat: string;
  /** UNTRUSTED text (never identity). */
  text: string;
  /** EXPLICIT host-verified boolean (NEVER inferred from JID shape). */
  isGroup: boolean;
  /** The host-verified conversation kind (ONLY "private" is admitted;
   *  group / public / unknown are refused — E001 FROZEN). */
  conversationKind: string;
  /** P18-R11 (ADDITIVE, OPTIONAL): the host-verified PROVENANCE metadata
   *  (the transport's fromMe flag / the history-sync marker / the
   *  OI-delivery correlation) — passed through to the ingress handler so
   *  the provenance gate can classify them (the transport NEVER
   *  interprets them). */
  fromMe?: boolean;
  historySync?: boolean;
  sendId?: string;
  missionId?: string;
}

export interface P18OutboundRecord {
  sendId: string;
  missionId: string;
  /** UNTRUSTED body (the double never interprets it). */
  body: string;
  /** P18-R08 (ADDITIVE, OPTIONAL): the ACTUAL recipient identity of the
   *  delivery (derived upstream from the event + the verified binding —
   *  NEVER from content). Recorded as the destinatario effettivo. */
  recipient?: string;
  /** P18-R08 (ADDITIVE, OPTIONAL): the linked account the delivery is
   *  addressed under. */
  account?: string;
  /** P18-R08 (ADDITIVE, OPTIONAL): the originating conversation (the ONLY
   *  lawful destination of an ordinary reply). */
  conversation?: string;
}

/** P18-R08: the delivery record the transport boundary OBSERVES (the
 *  destinatario effettivo + account + conversazione + contenuto of every
 *  send that succeeded — the INDEPENDENT evidence that the reply reached
 *  the intended recipient and no other). */
export interface P18DeliveryRecord {
  sendId: string;
  missionId: string;
  body: string;
  recipient: string;
  account: string;
  conversation: string;
  recordedAt: number;
}

export interface P18TransportCounters {
  pairings: number;
  connects: number;
  suspends: number;
  resumes: number;
  reconnects: number;
  reconnectAttempts: number;
  disassociations: number;
  restores: number;
  receives: number;
  dedupHits: number;
  missions: number;
  sends: number;
  acks: number;
  /** Unacked sends the recovery REFUSES to blind-replay. */
  blindReplayRefusals: number;
  /** P18-R04: recovery probes REFUSED because the outbound ledger is
   *  UNREADABLE / CORRUPT (UNREADABLE ≠ ABSENT — an explicit refusal,
   *  never a silent "empty" report). */
  recoveryRefusals: number;
  /** Explicit (host-decided) resends — NEVER automatic. */
  explicitResends: number;
}

export interface P18Transport {
  state(): P18TransportState;
  status(): TransportStatus;
  transitions(): readonly string[];
  counters(): P18TransportCounters;
  /** P18-R05: the current connection GENERATION (incremented on every
   *  fresh pairing; events tagged with a previous generation are
   *  refused). */
  connectionGeneration(): number;

  beginPairing(): { ok: boolean; code?: string; reason?: string; qr?: string };
  completePairing(): Promise<{ ok: boolean; code?: string; reason?: string }>;
  restore(): { ok: boolean; code?: string; reason?: string };
  suspend(): { ok: boolean; code?: string; reason?: string };
  resume(): { ok: boolean; code?: string; reason?: string };
  reconnect(): { ok: boolean; code?: string; reason?: string; attempt?: number };
  disassociate(): { ok: boolean; code?: string; reason?: string };

  receive(event: P18InboundEvent): { ok: boolean; deduped: boolean; code?: string; reason?: string };
  /** P18-R01 (additive): register a GATEWAY INGRESS handler — invoked for
   *  EVERY host-verified inbound event this transport receives (after the
   *  state gate + dedup). The gateway ingress seam registers here; the
   *  transport NEVER interprets the event (it is a pure transport boundary). */
  onInbound(handler: (event: P18InboundEvent) => void): void;
  send(record: P18OutboundRecord): { ok: boolean; code?: string; reason?: string };
  /** P18-R08 (ADDITIVE): the delivery log — the destinatario effettivo +
   *  account + conversazione + contenuto of EVERY send that succeeded (the
   *  INDEPENDENT recipient evidence; deterministic order). */
  deliveryRecords(): readonly P18DeliveryRecord[];
  ack(sendId: string): { ok: boolean; code?: string; reason?: string };
  recoverOutbox(): { ok: boolean; pending: Array<{ sendId: string; missionId: string; mayReplay: boolean; state: string }> };
  resend(sendId: string): { ok: boolean; code?: string; reason?: string };

  teardown(): void;
}

export function createP18Transport(opts: P18TransportOptions): P18Transport {
  if (!opts || typeof opts !== "object") throw new HostLifecycleError("p18-transport requires an options object");
  // The account is PINNED BEFORE any pairing (the P16-C discipline: an
  // invalid pin NEVER reaches the pairing flow).
  const account = pinExpectedAccount(opts.account);
  const stateDir = String(opts.stateDir ?? "");
  if (!stateDir) throw new HostLifecycleError("p18-transport requires a state directory");
  const now = typeof opts.now === "function" ? opts.now : () => Date.now();
  const maxReconnects = typeof opts.maxReconnects === "number" && opts.maxReconnects >= 0 ? opts.maxReconnects : 3;
  const authorizedInterlocutors = Array.isArray(opts.authorizedInterlocutors)
    ? opts.authorizedInterlocutors.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : [];
  const seed = typeof opts.syntheticSeed === "string" && opts.syntheticSeed ? opts.syntheticSeed : account;

  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(stateDir, 0o700); } catch { /* best-effort hardening */ }

  // ---- reuse the P16-C foundation (REUSE-FIRST; never re-implement) ----
  const keyStore = new HostKeyStore({ dir: stateDir, account });
  const credsWriter = createSerializedCredsWriter((state) => { keyStore.save(state); });
  const qrRenderer = createLocalQrRenderer();
  const sessionFile = path.join(stateDir, "p18-session-state.json");
  const outboxFile = path.join(stateDir, "p18-outbox.json");

  let current: P18TransportState = P18_TRANSPORT_STATES.DISCONNECTED;
  const transitionLog: string[] = [];
  const seenEventIds = new Set<string>();
  const inboundHandlers: Array<(event: P18InboundEvent) => void> = [];
  const outbox = new Map<string, { record: P18OutboundRecord; acked: boolean; sent: boolean }>();
  // P18-R08: the delivery log (the destinatario effettivo + account +
  // conversazione + contenuto of every successful send — the INDEPENDENT
  // recipient evidence).
  const deliveryLog: P18DeliveryRecord[] = [];
  const recordDelivery = (rec: P18OutboundRecord): void => {
    deliveryLog.push({
      sendId: rec.sendId, missionId: rec.missionId, body: rec.body,
      recipient: typeof rec.recipient === "string" ? rec.recipient : "",
      account: typeof rec.account === "string" ? rec.account : "",
      conversation: typeof rec.conversation === "string" ? rec.conversation : "",
      recordedAt: now(),
    });
  };
  let lastSyncVerified = false;
  // P18-UI03/UI05 (ADDITIVE): the ACTUAL last-sync time + the LAST
  // VERIFIED ERROR (the derivation sources of the ordinary surface —
  // NEVER a fabricated time; an explicit code, never silent).
  let lastSyncAt: number | null = null;
  let lastError: string | null = null;
  const noteError = (code: string | undefined): void => { lastError = typeof code === "string" && code ? code : lastError; };
  const clearError = (): void => { lastError = null; };
  let tornDown = false;

  const counters: P18TransportCounters = {
    pairings: 0, connects: 0, suspends: 0, resumes: 0, reconnects: 0,
    reconnectAttempts: 0, disassociations: 0, restores: 0, receives: 0,
    dedupHits: 0, missions: 0, sends: 0, acks: 0, blindReplayRefusals: 0,
    recoveryRefusals: 0, explicitResends: 0,
  };

  // P18-R05: the CONNECTION GENERATION — a MONOTONIC counter persisted
  // ALONGSIDE the transport state (it survives disassociate/re-pair: the
  // generations are a property of the account's connection HISTORY, not
  // of a single instance). Incremented on every fresh pairing (a new
  // connection generation). Events belonging to a PREVIOUS generation
  // are REFUSED (a stale echo / stale sync from a dead connection never
  // acquires).
  const generationFile = path.join(stateDir, "p18-generation.json");
  function readGeneration(): number {
    try {
      const raw = JSON.parse(fs.readFileSync(generationFile, "utf8")) as { generation?: unknown };
      if (raw && typeof raw === "object" && typeof raw.generation === "number" && Number.isInteger(raw.generation) && raw.generation >= 0) return raw.generation;
    } catch { /* absent / unreadable => 0 (a fresh lineage) */ }
    return 0;
  }
  function persistGeneration(): void {
    try { fs.writeFileSync(generationFile, JSON.stringify({ generation: connectionGeneration }), { mode: 0o600 }); } catch { /* best-effort */ }
  }
  // P18-R11 (ADDITIVE, GATED): the STRICT generation readers. The
  // corrupt state is DISTINGUISHED from the absent state (a fresh lineage
  // is legitimate; a CORRUPT state is NEVER a fabricated generation — NO
  // elevation). The baseline readers above stand byte-identically for the
  // declared legacy path (generationEnforcement ABSENT).
  function readGenerationStrict(): { ok: true; generation: number } | { ok: false; reason: string } {
    if (!fs.existsSync(generationFile)) return { ok: true, generation: 0 };
    try {
      const raw = JSON.parse(fs.readFileSync(generationFile, "utf8")) as { generation?: unknown };
      if (raw && typeof raw === "object" && typeof raw.generation === "number" && Number.isInteger(raw.generation) && raw.generation >= 0) return { ok: true, generation: raw.generation };
      return { ok: false, reason: "the persisted generation state is INVALID (a numeric, non-negative integer is REQUIRED)" };
    } catch {
      return { ok: false, reason: "the persisted generation state is UNREADABLE / CORRUPT" };
    }
  }
  function persistGenerationStrict(): boolean {
    try { fs.writeFileSync(generationFile, JSON.stringify({ generation: connectionGeneration }), { mode: 0o600 }); return true; } catch { return false; }
  }
  let connectionGeneration = readGeneration();

  const transition = (from: P18TransportState, to: P18TransportState): void => {
    transitionLog.push(from + "->" + to);
    current = to;
  };

  const readSession = (): SessionState | null => {
    if (!fs.existsSync(sessionFile)) return null;
    try {
      const raw = JSON.parse(fs.readFileSync(sessionFile, "utf-8")) as SessionState;
      if (!raw || typeof raw !== "object" || typeof raw.state !== "string" || typeof raw.account !== "string") return null;
      return raw;
    } catch {
      return null;
    }
  };

  const persistSession = (): void => {
    const doc: SessionState = {
      state: current,
      account,
      pairedAt: now(),
      lastSyncVerified,
      generation: (readSession()?.generation ?? 0) + 1,
    };
    const tmp = sessionFile + ".tmp-" + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(doc), { mode: 0o600 });
    try { fs.chmodSync(tmp, 0o600); } catch { /* best-effort */ }
    fs.renameSync(tmp, sessionFile);
  };

  const persistOutbox = (): void => {
    const rows = Array.from(outbox.entries()).map(([sendId, e]) => ({ sendId, record: e.record, acked: e.acked, sent: e.sent }));
    const tmp = outboxFile + ".tmp-" + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(rows), { mode: 0o600 });
    try { fs.chmodSync(tmp, 0o600); } catch { /* best-effort */ }
    fs.renameSync(tmp, outboxFile);
  };

  const loadOutbox = (): void => {
    outbox.clear();
    if (!fs.existsSync(outboxFile)) return;
    try {
      const rows = JSON.parse(fs.readFileSync(outboxFile, "utf-8")) as Array<{ sendId: string; record: P18OutboundRecord; acked: boolean; sent: boolean }>;
      if (!Array.isArray(rows)) return;
      for (const row of rows) {
        if (row && typeof row.sendId === "string" && row.record) outbox.set(row.sendId, { record: row.record, acked: Boolean(row.acked), sent: Boolean(row.sent) });
      }
    } catch { /* a corrupt outbox is treated as empty (fail closed: nothing replays) */ }
  };

  const loadCreds = (): { ok: boolean; code?: string; reason?: string } => {
    let creds: unknown;
    try {
      creds = keyStore.load();
    } catch {
      return { ok: false, code: P18_TRANSPORT_CODES.CREDS_CORRUPT, reason: "the account key file is CORRUPT — refusing (fail closed; never silently paired)" };
    }
    if (creds === null || creds === undefined) {
      return { ok: false, code: P18_TRANSPORT_CODES.CREDS_ABSENT, reason: "credentials are ABSENT — refusing (fail closed)" };
    }
    return { ok: true };
  };

  // The bounded reconnect: suspended => connected, bounded by the explicit
  // budget; exhaustion is an EXPLICIT terminal code (never silent).
  const reconnect = (): { ok: boolean; code?: string; reason?: string; attempt?: number } => {
    if (tornDown) return { ok: false, code: P18_TRANSPORT_CODES.INVALID_STATE, reason: "the transport is torn down" };
    if (current === P18_TRANSPORT_STATES.DISASSOCIATED) {
      return { ok: false, code: P18_TRANSPORT_CODES.DISASSOCIATED_NO_RECONNECT, reason: "disassociation is PERMANENT — NO implicit reconnection" };
    }
    if (current !== P18_TRANSPORT_STATES.SUSPENDED) {
      return { ok: false, code: P18_TRANSPORT_CODES.INVALID_STATE, reason: "reconnect requires the suspended state (current: " + current + ")" };
    }
    counters.reconnectAttempts++;
    if (counters.reconnectAttempts > maxReconnects) {
      return { ok: false, code: P18_TRANSPORT_CODES.RECONNECT_BUDGET_EXHAUSTED, reason: "the reconnect budget (" + maxReconnects + ") is exhausted — explicit terminal (attempt " + counters.reconnectAttempts + ")" };
    }
    const creds = loadCreds();
    if (!creds.ok) { noteError(creds.code); return { ok: false, code: creds.code, reason: creds.reason }; }
    transition(P18_TRANSPORT_STATES.SUSPENDED, P18_TRANSPORT_STATES.CONNECTED);
    lastSyncVerified = true;
    lastSyncAt = now();
    clearError();
    counters.reconnects++;
    persistSession();
    return { ok: true, attempt: counters.reconnectAttempts };
  };

  return {
    state(): P18TransportState { return current; },

    status(): TransportStatus {
      return {
        state: current,
        stateLabel: P18_STATE_LABELS[current],
        maskedAccount: maskAccountJid(account),
        lastSyncVerified,
        authorizedInterlocutors: [...authorizedInterlocutors],
        lastSyncAt,
        lastError,
        reconnectAttempts: counters.reconnectAttempts,
      };
    },

    transitions(): readonly string[] { return [...transitionLog]; },

    counters(): P18TransportCounters { return { ...counters }; },
    connectionGeneration(): number { return connectionGeneration; },
    deliveryRecords(): readonly P18DeliveryRecord[] { return deliveryLog.map((d) => ({ ...d })); },

    beginPairing(): { ok: boolean; code?: string; reason?: string; qr?: string } {
      if (tornDown) return { ok: false, code: P18_TRANSPORT_CODES.INVALID_STATE, reason: "the transport is torn down" };
      if (current !== P18_TRANSPORT_STATES.DISCONNECTED) {
        return { ok: false, code: P18_TRANSPORT_CODES.INVALID_STATE, reason: "pairing is only reachable from disconnected (current: " + current + ")" };
      }
      const { payload } = createSyntheticQrPayload(seed + ":" + counters.pairings);
      qrRenderer.showQR(payload);
      transition(P18_TRANSPORT_STATES.DISCONNECTED, P18_TRANSPORT_STATES.PAIRING);
      counters.pairings++;
      return { ok: true, qr: payload };
    },

    async completePairing(): Promise<{ ok: boolean; code?: string; reason?: string }> {
      if (current !== P18_TRANSPORT_STATES.PAIRING) {
        return { ok: false, code: P18_TRANSPORT_CODES.INVALID_STATE, reason: "completePairing requires the pairing state (current: " + current + ")" };
      }
      const displayed = qrRenderer.current();
      if (displayed === null) {
        return { ok: false, code: P18_TRANSPORT_CODES.NO_QR_DISPLAYED, reason: "no synthetic QR is displayed (pairing not armed)" };
      }
      if (!isSyntheticQrPayload(displayed)) {
        return { ok: false, code: P18_TRANSPORT_CODES.QR_NOT_SYNTHETIC, reason: "the displayed QR is NOT the synthetic double — refusing (fail closed)" };
      }
      // P18-R11 (ADDITIVE, GATED): the CORRUPT generation state is
      // NEVER silently replaced by a fabricated generation (NO
      // elevation): the pairing completion is REFUSED fail-closed.
      if (opts.generationEnforcement === true) {
        const strict = readGenerationStrict();
        if (!strict.ok) {
          return { ok: false, code: P18_TRANSPORT_CODES.GENERATION_STATE_CORRUPT, reason: strict.reason + " — the transport NEVER fabricates a generation (NO elevation)" };
        }
      }
      // Persist the SYNTHETIC creds (serialized writer; the marker makes
      // them unmistakably synthetic — never a real credential). AWAITED so
      // the credential is on disk before any subsequent restore/reconnect.
      await credsWriter.write({ synthetic: true, account, pairedAt: now() });
      qrRenderer.showQR(null); // clear the QR (LOCAL-only; never persisted)
      // P18-R05: a fresh pairing opens a NEW connection GENERATION (the
      // previous generation's events are now stale — refused). The
      // counter is PERSISTED (it survives disassociate/re-pair).
      // P18-R11 (ADDITIVE, GATED): the generation persistence is NO
      // longer best-effort — a FAILED persistence leaves the new
      // connection NOT operationally published (the pairing completion
      // is REFUSED fail-closed; the state stays PAIRING until the state
      // is safe).
      const nextGeneration = connectionGeneration + 1;
      if (opts.generationEnforcement === true) {
        const prev = connectionGeneration;
        connectionGeneration = nextGeneration;
        if (!persistGenerationStrict()) {
          connectionGeneration = prev;
          return { ok: false, code: P18_TRANSPORT_CODES.GENERATION_PERSIST_FAILED, reason: "the generation persistence FAILED — the new connection is NOT operationally published until the state is safe (fail closed)" };
        }
      } else {
        connectionGeneration = nextGeneration;
        persistGeneration();
      }
      transition(P18_TRANSPORT_STATES.PAIRING, P18_TRANSPORT_STATES.CONNECTED);
      lastSyncVerified = true;
      lastSyncAt = now();
      clearError();
      counters.connects++;
      persistSession();
      return { ok: true };
    },

    restore(): { ok: boolean; code?: string; reason?: string } {
      if (tornDown) return { ok: false, code: P18_TRANSPORT_CODES.INVALID_STATE, reason: "the transport is torn down" };
      const session = readSession();
      if (session === null) {
        // A corrupt session file reads as null => the SAME safe refusal.
        const exists = fs.existsSync(sessionFile);
        const code = exists ? P18_TRANSPORT_CODES.SESSION_CORRUPT : P18_TRANSPORT_CODES.SESSION_ABSENT;
        noteError(code);
        return exists
          ? { ok: false, code, reason: "the session state file is CORRUPT — refusing (fail closed)" }
          : { ok: false, code, reason: "no persisted session to restore (fail closed)" };
      }
      // A persisted DISASSOCIATED session is PERMANENT: never restored.
      if (session.state === P18_TRANSPORT_STATES.DISASSOCIATED) {
        return { ok: false, code: P18_TRANSPORT_CODES.DISASSOCIATED_NO_RECONNECT, reason: "the persisted session is DISASSOCIATED (permanent; keys deleted) — never restored" };
      }
      // The credentials must be present + readable (fail closed).
      const creds = loadCreds();
      if (!creds.ok) { noteError(creds.code); return { ok: false, code: creds.code, reason: creds.reason }; }
      loadOutbox();
      // P18-UI04 (ADDITIVE): a persisted SUSPENDED session is restored AS
      // SUSPENDED — the credentials are KEPT and the connection resumes
      // ONLY on an EXPLICIT resume (the suspension SURVIVES the gateway
      // restart; NO implicit reconnection).
      if (session.state === P18_TRANSPORT_STATES.SUSPENDED) {
        transition(current, P18_TRANSPORT_STATES.SUSPENDED);
        lastSyncVerified = false;
        lastSyncAt = null;
        counters.restores++;
        return { ok: true };
      }
      transition(current, P18_TRANSPORT_STATES.CONNECTED);
      lastSyncVerified = true;
      lastSyncAt = now();
      clearError();
      counters.restores++;
      counters.connects++;
      return { ok: true };
    },

    suspend(): { ok: boolean; code?: string; reason?: string } {
      if (current !== P18_TRANSPORT_STATES.CONNECTED) {
        return { ok: false, code: P18_TRANSPORT_CODES.INVALID_STATE, reason: "suspend requires the connected state (current: " + current + ")" };
      }
      transition(P18_TRANSPORT_STATES.CONNECTED, P18_TRANSPORT_STATES.SUSPENDED);
      // Credentials are KEPT on suspension (the key store is untouched).
      counters.suspends++;
      persistSession();
      return { ok: true };
    },

    resume(): { ok: boolean; code?: string; reason?: string } {
      if (current !== P18_TRANSPORT_STATES.SUSPENDED) {
        return { ok: false, code: P18_TRANSPORT_CODES.INVALID_STATE, reason: "resume requires the suspended state (current: " + current + ")" };
      }
      const r = reconnect();
      if (r.ok) counters.resumes++;
      return { ok: r.ok, code: r.code, reason: r.reason };
    },

    reconnect,

    disassociate(): { ok: boolean; code?: string; reason?: string } {
      if (current === P18_TRANSPORT_STATES.DISASSOCIATED) {
        return { ok: false, code: P18_TRANSPORT_CODES.DISASSOCIATED_NO_RECONNECT, reason: "already disassociated (permanent)" };
      }
      // PERMANENT: delete the key material + the session state; terminal.
      keyStore.delete();
      try { fs.rmSync(sessionFile, { force: true }); } catch { /* already absent */ }
      qrRenderer.showQR(null);
      transition(current, P18_TRANSPORT_STATES.DISASSOCIATED);
      lastSyncVerified = false;
      lastSyncAt = null;
      lastError = null;
      counters.disassociations++;
      return { ok: true, code: P18_TRANSPORT_CODES.DISASSOCIATED_NO_RECONNECT, reason: "disassociated: keys deleted; NO implicit reconnection" };
    },

    onInbound(handler: (event: P18InboundEvent) => void): void {
      if (typeof handler === "function") inboundHandlers.push(handler);
    },

    receive(event: P18InboundEvent): { ok: boolean; deduped: boolean; code?: string; reason?: string } {
      if (current !== P18_TRANSPORT_STATES.CONNECTED) {
        return { ok: false, deduped: false, code: P18_TRANSPORT_CODES.INVALID_STATE, reason: "ingress requires the connected state (current: " + current + ")" };
      }
      const ev = event as Partial<P18InboundEvent> | undefined;
      if (!ev || typeof ev.eventId !== "string" || !ev.eventId || typeof ev.sender !== "string" || !ev.sender
        || typeof ev.chat !== "string" || !ev.chat || typeof ev.isGroup !== "boolean" || typeof ev.conversationKind !== "string" || typeof ev.text !== "string") {
        return { ok: false, deduped: false, code: P18_TRANSPORT_CODES.INVALID_STATE, reason: "host-verified identity fields are REQUIRED (fail closed)" };
      }
      // E001 FROZEN: group / public / unknown conversation kinds are
      // REFUSED at ingress (private-only). This is FROZEN — never relaxed.
      if (ev.conversationKind === "group" || ev.isGroup === true) {
        return { ok: false, deduped: false, code: P18_TRANSPORT_CODES.E001_GROUP_REFUSED, reason: "group conversation kind is REFUSED at ingress (E001 FROZEN; private-only)" };
      }
      if (ev.conversationKind === "public") {
        return { ok: false, deduped: false, code: P18_TRANSPORT_CODES.E001_PUBLIC_REFUSED, reason: "public conversation kind is REFUSED at ingress (E001 FROZEN)" };
      }
      if (ev.conversationKind !== "private") {
        return { ok: false, deduped: false, code: P18_TRANSPORT_CODES.E001_UNKNOWN_REFUSED, reason: "unknown conversation kind is REFUSED at ingress (only the explicit private kind is admitted)" };
      }
      // P18-R11 (ADDITIVE, GATED): in the adoptable governed profile the
      // VERIFIABLE generation is MANDATORY — an event with NO numeric
      // generation is REFUSED fail-closed (the generation-agnostic
      // behavior stands ONLY in the declared legacy path).
      if (opts.generationEnforcement === true && typeof ev.generation !== "number") {
        return { ok: false, deduped: false, code: P18_TRANSPORT_CODES.GENERATION_REQUIRED, reason: "the gated generationEnforcement is PRESENT and the event carries NO numeric generation — REFUSED fail-closed (in the adoptable governed profile the verifiable generation is MANDATORY)" };
      }
      // P18-R05: an event belonging to a PREVIOUS connection GENERATION
      // is REFUSED (a stale echo / a stale sync from a dead connection —
      // the current connection NEVER inherits authority from the past).
      // An UNGENERATED event (the experimental baseline) is unaffected.
      if (typeof ev.generation === "number" && ev.generation !== connectionGeneration) {
        return { ok: false, deduped: false, code: P18_TRANSPORT_CODES.STALE_GENERATION, reason: "the event belongs to a PREVIOUS connection generation (current: " + connectionGeneration + ") — REFUSED (a stale echo / stale sync NEVER acquires)" };
      }
      counters.receives++;
      // P18-R03: the DEDUP KEY considers the TRANSPORT namespace + the
      // ACCOUNT + the STABLE MESSAGE identifier + the CONVERSATION
      // dimensions (two distinct events with the same local identifier
      // belonging to different accounts NEVER collide improperly).
      const dedupKey = "p18-whatsapp:" + account + ":" + ev.chat + ":" + ev.eventId;
      // The in-memory Set REMAINS the LOCAL optimization (an in-process
      // hit short-circuits; the durable seam is authoritative).
      if (seenEventIds.has(dedupKey)) {
        counters.dedupHits++;
        return { ok: true, deduped: true, code: P18_TRANSPORT_CODES.DUPLICATE_EVENT, reason: "duplicate event deduplicated by the LOCAL optimization (no second mission)" };
      }
      // P18-R03: the AUTHORITATIVE persistent source — the E001 durable
      // inbound lifecycle (REUSED through the injected port; NEVER a
      // second one). ABSENT => the Set stands alone (the experimental
      // baseline). PRESENT => a durable dedup HIT NEVER re-acquires
      // (E-CE07: NO second mission); a FAILED / invalid decision FAILS
      // CLOSED (no mission on dedup uncertainty).
      if (opts.durableDedup) {
        let decision: { duplicate: boolean };
        try {
          decision = opts.durableDedup.ingest({ dedupKey, eventId: ev.eventId, account, conversation: ev.chat, sender: ev.sender });
        } catch {
          return { ok: false, deduped: false, code: P18_TRANSPORT_CODES.DURABLE_DEDUP_FAILED, reason: "the durable dedup seam FAILED — FAIL CLOSED (no mission on dedup uncertainty; never a silent pass)" };
        }
        if (!decision || typeof decision !== "object" || typeof decision.duplicate !== "boolean") {
          return { ok: false, deduped: false, code: P18_TRANSPORT_CODES.DURABLE_DEDUP_FAILED, reason: "the durable dedup seam returned an INVALID decision — FAIL CLOSED (no mission on dedup uncertainty)" };
        }
        if (decision.duplicate) {
          counters.dedupHits++;
          return { ok: true, deduped: true, code: P18_TRANSPORT_CODES.DUPLICATE_EVENT_DURABLE, reason: "duplicate event deduplicated by the AUTHORITATIVE durable source (E001 lifecycle; no second mission, no second effect, no second blind delivery)" };
        }
        // The local Set is populated FROM the durable source (the
        // optimization NEVER precedes the authoritative record).
        seenEventIds.add(dedupKey);
      } else {
        seenEventIds.add(dedupKey);
      }
      counters.missions++;
      // P18-R01: the GATEWAY INGRESS acquires the event. The transport is a
      // PURE transport boundary — it NEVER interprets the event; it only hands
      // it to the registered ingress handler(s). A duplicate NEVER re-acquires.
      for (const h of inboundHandlers) {
        try { h({ eventId: ev.eventId, sender: ev.sender, chat: ev.chat, text: ev.text, isGroup: ev.isGroup, conversationKind: ev.conversationKind, ...(typeof ev.generation === "number" ? { generation: ev.generation } : {}), ...(typeof ev.fromMe === "boolean" ? { fromMe: ev.fromMe } : {}), ...(typeof ev.historySync === "boolean" ? { historySync: ev.historySync } : {}), ...(typeof ev.sendId === "string" ? { sendId: ev.sendId } : {}), ...(typeof ev.missionId === "string" ? { missionId: ev.missionId } : {}) }); } catch { /* the ingress handler must never break the transport */ }
      }
      return { ok: true, deduped: false };
    },

    send(record: P18OutboundRecord): { ok: boolean; code?: string; reason?: string } {
      if (current !== P18_TRANSPORT_STATES.CONNECTED) {
        return { ok: false, code: P18_TRANSPORT_CODES.INVALID_STATE, reason: "send requires the connected state (current: " + current + ")" };
      }
      const rec = record as Partial<P18OutboundRecord> | undefined;
      if (!rec || typeof rec.sendId !== "string" || !rec.sendId || typeof rec.missionId !== "string" || !rec.missionId || typeof rec.body !== "string") {
        return { ok: false, code: P18_TRANSPORT_CODES.INVALID_STATE, reason: "an outbound record requires sendId + missionId + body" };
      }
      // P18-R08 (ADDITIVE, GATED): the recipient-bound delivery boundary.
      // ABSENT => the baseline stands. PRESENT => the record MUST carry the
      // recipient contract dimensions (fail closed: an unaddressed reply
      // NEVER leaves the boundary).
      if (opts.requireRecipientBinding === true) {
        if (typeof rec.recipient !== "string" || !rec.recipient || typeof rec.account !== "string" || !rec.account || typeof rec.conversation !== "string" || !rec.conversation) {
          return { ok: false, code: P18_TRANSPORT_CODES.RECIPIENT_BINDING_REQUIRED, reason: "the gated requireRecipientBinding is PRESENT and the record is MISSING a recipient dimension (recipient + account + conversation are REQUIRED — fail closed)" };
        }
      }
      // P18-R04: the E001 OUTBOUND LEDGER is the AUTHORITATIVE durable
      // outbox (REUSED — never a second ledger). UNREADABLE ≠ ABSENT: an
      // unreadable/corrupt ledger REFUSES the affected new deliveries
      // (fail closed; the corrupt bytes are NEVER overwritten — NO silent
      // zeroing). The INTENT is persisted BEFORE the send (the EXCLUSIVE
      // dispatch claim — E-W05); the send settles WITH transport evidence.
      if (opts.outboundLedger) {
        const ledger = opts.outboundLedger;
        const destination = typeof opts.outboundDestination === "string" && opts.outboundDestination ? opts.outboundDestination : "";
        if (!destination) {
          return { ok: false, code: P18_TRANSPORT_CODES.OUTBOX_LEDGER_REFUSED, reason: "the outbound ledger requires a runtime-verified destination (E-CE10 — fail closed; an empty destination is NEVER reserved)" };
        }
        const full: P18OutboundRecord = {
          sendId: rec.sendId, missionId: rec.missionId, body: rec.body,
          // P18-R08: the recipient dimensions ride the durable ledger
          // record as well (the destinatario effettivo is part of the
          // delivery identity — NEVER dropped by the ledger path).
          ...(typeof rec.recipient === "string" ? { recipient: rec.recipient } : {}),
          ...(typeof rec.account === "string" ? { account: rec.account } : {}),
          ...(typeof rec.conversation === "string" ? { conversation: rec.conversation } : {}),
        };
        try {
          ledger.reserve(rec.sendId, full, destination);
          ledger.dispatch(rec.sendId, full);
        } catch (err) {
          const msg = String(err instanceof Error ? err.message : err);
          if (/unreadable|unsupported shape|record invalid/i.test(msg)) {
            return { ok: false, code: P18_TRANSPORT_CODES.OUTBOX_LEDGER_UNREADABLE, reason: "the outbound ledger is UNREADABLE / CORRUPT — the affected new deliveries are REFUSED (fail closed; UNREADABLE ≠ ABSENT; the corrupt bytes are NEVER overwritten — NO silent zeroing): " + msg };
          }
          if (/only delivery_reserved can be dispatched/i.test(msg)) {
            return { ok: false, code: P18_TRANSPORT_CODES.DUPLICATE_EVENT, reason: "the send is already settled on the durable ledger (idempotent; NO duplicate send)" };
          }
          return { ok: false, code: P18_TRANSPORT_CODES.OUTBOX_LEDGER_REFUSED, reason: "the outbound ledger refused the delivery (fail closed; explicit, never silent): " + msg };
        }
        recordDelivery(full);
        counters.sends++;
        return { ok: true };
      }
      if (outbox.has(rec.sendId)) {
        return { ok: false, code: P18_TRANSPORT_CODES.DUPLICATE_EVENT, reason: "sendId already present (idempotent; no duplicate send)" };
      }
      outbox.set(rec.sendId, { record: { sendId: rec.sendId, missionId: rec.missionId, body: rec.body, ...(typeof rec.recipient === "string" ? { recipient: rec.recipient } : {}), ...(typeof rec.account === "string" ? { account: rec.account } : {}), ...(typeof rec.conversation === "string" ? { conversation: rec.conversation } : {}) }, acked: false, sent: true });
      persistOutbox();
      recordDelivery(rec as P18OutboundRecord);
      counters.sends++;
      return { ok: true };
    },

    ack(sendId: string): { ok: boolean; code?: string; reason?: string } {
      // P18-R04: the acknowledgement rides the E001 ledger's observation
      // gate — reachable ONLY through transport-correlated evidence (a
      // confirmation without evidence REFUSES — never a silent ack).
      if (opts.outboundLedger) {
        const ledger = opts.outboundLedger;
        try {
          ledger.acknowledge(String(sendId ?? ""));
        } catch (err) {
          const msg = String(err instanceof Error ? err.message : err);
          if (/unreadable|unsupported shape|record invalid/i.test(msg)) {
            return { ok: false, code: P18_TRANSPORT_CODES.OUTBOX_LEDGER_UNREADABLE, reason: "the outbound ledger is UNREADABLE / CORRUPT — the acknowledgement is REFUSED (fail closed; UNREADABLE ≠ ABSENT): " + msg };
          }
          return { ok: false, code: P18_TRANSPORT_CODES.OUTBOX_LEDGER_REFUSED, reason: "the acknowledgement is REFUSED by the ledger's observation gate (a delivery confirmation requires correlated evidence — fail closed): " + msg };
        }
        counters.acks++;
        return { ok: true };
      }
      const entry = outbox.get(String(sendId ?? ""));
      if (!entry) return { ok: false, code: P18_TRANSPORT_CODES.INVALID_STATE, reason: "unknown sendId" };
      if (entry.acked) return { ok: false, code: P18_TRANSPORT_CODES.DUPLICATE_EVENT, reason: "already acked (idempotent)" };
      entry.acked = true;
      persistOutbox();
      counters.acks++;
      return { ok: true };
    },

    recoverOutbox(): { ok: boolean; pending: Array<{ sendId: string; missionId: string; mayReplay: boolean; state: string }> } {
      // P18-R04: recovery rides the E001 ledger. UNREADABLE ≠ ABSENT: an
      // unreadable/corrupt ledger makes recovery REFUSE explicitly (the
      // affected deliveries are NEVER reported as "empty" — the knowledge
      // needed to prevent duplications is NEVER lost silently). A
      // readable ledger recovers ORDINARILY; a delivery_reserved record at
      // load has an unverifiable outcome and recovers as an explicit
      // uncertainty (NEVER a blind resend).
      if (opts.outboundLedger) {
        const ledger = opts.outboundLedger;
        let states: P18OutboundLedgerState[];
        try {
          ledger.load();
          states = ledger.list();
        } catch {
          counters.recoveryRefusals++;
          return { ok: false, pending: [] };
        }
        const pending: Array<{ sendId: string; missionId: string; mayReplay: boolean; state: string }> = [];
        for (const st of states) {
          if (st.state === "acknowledged") continue;
          // An UNACKED delivery is NEVER blind-replayed on recovery: the
          // state is explicit uncertainty (mayReplay=false). A resend
          // requires an EXPLICIT host decision (resend()).
          counters.blindReplayRefusals++;
          pending.push({ sendId: st.deliveryId, missionId: st.deliveryId, mayReplay: false, state: "explicit_uncertainty_no_replay" });
        }
        return { ok: true, pending };
      }
      loadOutbox();
      const pending: Array<{ sendId: string; missionId: string; mayReplay: boolean; state: string }> = [];
      for (const [sendId, entry] of outbox.entries()) {
        if (entry.acked) continue;
        // An UNACKED send is NEVER blind-replayed on recovery: the state
        // is explicit uncertainty (mayReplay=false). A resend requires an
        // EXPLICIT host decision (resend()).
        counters.blindReplayRefusals++;
        pending.push({ sendId, missionId: entry.record.missionId, mayReplay: false, state: "explicit_uncertainty_no_replay" });
      }
      return { ok: true, pending };
    },

    resend(sendId: string): { ok: boolean; code?: string; reason?: string } {
      // P18-R04: the explicit (host-decided) resend rides the E001 ledger —
      // an acked / transport-evidenced delivery is NEVER re-sent (NO blind
      // resend); a delivery_uncertain outcome REQUIRES reconciliation or
      // intervention (an explicit resend of an UNCERTAIN outcome is NEVER
      // authorized by the transport alone).
      if (opts.outboundLedger) {
        const ledger = opts.outboundLedger;
        const sid = String(sendId ?? "");
        let st: P18OutboundLedgerState | null;
        try {
          st = ledger.state(sid);
        } catch {
          return { ok: false, code: P18_TRANSPORT_CODES.OUTBOX_LEDGER_REFUSED, reason: "the resend is REFUSED by the outbound ledger (UNREADABLE ≠ ABSENT — fail closed; the corrupt state is NEVER silently zeroed)" };
        }
        if (!st) return { ok: false, code: P18_TRANSPORT_CODES.INVALID_STATE, reason: "unknown sendId" };
        if (st.state === "acknowledged" || st.hasTransportEvidence || st.state === "sent") {
          return { ok: false, code: P18_TRANSPORT_CODES.NO_BLIND_REPLAY, reason: "the delivery is already settled (acked / transport-evidenced) — a resend would DUPLICATE it (NO blind resend)" };
        }
        if (st.state === "delivery_uncertain") {
          return { ok: false, code: P18_TRANSPORT_CODES.NO_BLIND_REPLAY, reason: "the delivery outcome is EXPLICITLY UNCERTAIN — reconciliation or intervention is REQUIRED (the transport NEVER blind-replays; an explicit resend of an uncertain outcome is NEVER authorized)" };
        }
        return { ok: false, code: P18_TRANSPORT_CODES.OUTBOX_LEDGER_REFUSED, reason: "a delivery_reserved record can only be settled by completing its dispatch (the transport NEVER re-sends an unsettled delivery — explicit intervention required)" };
      }
      const entry = outbox.get(String(sendId ?? ""));
      if (!entry) return { ok: false, code: P18_TRANSPORT_CODES.INVALID_STATE, reason: "unknown sendId" };
      if (entry.acked) return { ok: false, code: P18_TRANSPORT_CODES.NO_BLIND_REPLAY, reason: "the send is already acked — no resend" };
      // An EXPLICIT (host-decided) resend — NEVER automatic.
      entry.sent = true;
      persistOutbox();
      counters.explicitResends++;
      return { ok: true };
    },

    teardown(): void {
      if (tornDown) return;
      tornDown = true;
      qrRenderer.showQR(null);
    },
  };
}
