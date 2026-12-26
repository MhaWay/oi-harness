/**
 * G001-P19-A (REV-G-001-73 / REV-G-001-74) — THE SHARED WITNESS RIG
 * (EXPERIMENTAL, OFFLINE — the P19-A witnesses W01/W02/W03/W04/W13 ride
 * it; the rig is NOT a suite — it carries NO manifest entry).
 *
 * THE COMPOSITION THE WITNESS OBSERVES (the SAME chain the gateway wires):
 *   1. the FROZEN channel-authority primitives (derivePrincipal /
 *      evaluateChannelAction / mayShareIdentities / resolveAssociated-
 *      Identities) — REUSED, NEVER modified;
 *   2. the P17 LIVE policy resolution (p17GovernedResolution over the
 *      p17LiveDocumentReader — a FRESH full load at EVERY dispatch, NO
 *      cache);
 *   3. the P19 LIVE association reader (p19LiveAssociationReader — a FRESH
 *      full store load at EVERY dispatch, NO cache; an unreadable registry
 *      resolves to EMPTY — fail closed: no sharing, never a silent allow);
 *   4. the FROZEN governed seam (p17GovernedChannelSeam — the `associations`
 *      vector POPULATED from the durable host-verified records ONLY —
 *      NEVER from message content or model input);
 *   5. the controlled effect boundary: the INDEPENDENT append-only
 *      invocation counter (a UNIQUE executionId per ACTUAL effect
 *      execution — the file count is NEVER the proof; the P17-BC14/W23
 *      discipline).
 *
 * THE TWO GATES OF ONE DISPATCH (both directly observed):
 *   (a) the FROZEN channel gate (the CURRENT P17 policy — whitelist /
 *       namespace / fail-closed) => `admitted`;
 *   (b) the ASSOCIATION sharing check (mayShareIdentities over the LIVE
 *       vector — the association makes the cross-identity disclosure
 *       VERIFIABLE; NO association => the FROZEN isolation) => `shared`.
 * The controlled effect executes ONLY when BOTH gates pass.
 *
 * ASSOCIAZIONE ≠ AUTOREVOLITÀ: the rig NEVER feeds an association into an
 * authority surface — the effective authority stays the CURRENT binding
 * policy (the witnesses assert the authority isolation directly).
 *
 * Node --experimental-strip-types: NO enums, NO namespaces, NO constructor
 * parameter properties. OFFLINE: synthetic identities; NO real communication.
 */

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  derivePrincipal,
  evaluateChannelAction,
  mayShareIdentities,
} from "../../packages/gateway/src/core/channel-authority-p14.ts";
import type { ChannelBinding, ChannelPolicy, PrincipalAssociation } from "../../packages/gateway/src/core/channel-authority-p14.ts";
import { p17GovernedChannelSeam, p17GovernedResolution } from "../../packages/gateway/src/p17-runtime-seam.ts";
import type { P17SeamResolutionState } from "../../packages/gateway/src/p17-runtime-seam.ts";
import { P17AdminPolicyStore } from "../../packages/gateway/src/p17-admin-store.ts";
import type { P17PolicyDocument, P17Profile } from "../../packages/gateway/src/p17-admin-store.ts";
import {
  P19PersonaAdministrationService,
  p19LiveAssociationReader,
} from "../../packages/gateway/src/p19-persona-registry.ts";
import type { P19AssocResolutionState, P19AssociationResolution } from "../../packages/gateway/src/p19-persona-registry.ts";

// ===========================================================================
// The synthetic host-verified identities (OFFLINE — no real credentials).
// ===========================================================================

export const P19_RIG_ACCOUNT_WA = "393331234567@s.whatsapp.net";

/** Manu on the WebUI channel (the local host-authenticated session). */
export const BIND_MANU_WEBUI: ChannelBinding = { channel: "local", account: "manu@host", conversation: "p19-rig-dm-webui", sender: "manu@host", isGroup: false };
/** Manu on the WhatsApp channel (the SAME person, a DIFFERENT channel). */
export const BIND_MANU_WA: ChannelBinding = { channel: "whatsapp", account: P19_RIG_ACCOUNT_WA, conversation: "p19-rig-dm-manu-wa", sender: P19_RIG_ACCOUNT_WA, isGroup: false };
/** Luca (a DIFFERENT person sharing the same associated account). */
export const BIND_LUCA_WA: ChannelBinding = { channel: "whatsapp", account: P19_RIG_ACCOUNT_WA, conversation: "p19-rig-dm-luca", sender: "555@lid", isGroup: false };
/** A stranger on the SAME account+conversation shape (an unknown sender). */
export const BIND_STRANIERO_WA: ChannelBinding = { channel: "whatsapp", account: P19_RIG_ACCOUNT_WA, conversation: "p19-rig-dm-unknown", sender: "999@lid", isGroup: false };
/** A THIRD channel (telegram) — the W13 non-transitivity endpoint. */
export const BIND_C_TG: ChannelBinding = { channel: "telegram", account: "manu-tg-id", conversation: "p19-rig-dm-c", sender: "manu-tg-id", isGroup: false };
/** The SAME textual identity on a NON-associated channel (the W02 case:
 *  the SAME account string on a DIFFERENT channel => a DIFFERENT
 *  principal — the FROZEN derivation NEVER collapses them). */
export const BIND_SAME_TEXT_TG: ChannelBinding = { channel: "telegram", account: P19_RIG_ACCOUNT_WA, conversation: "p19-rig-dm-same-text", sender: P19_RIG_ACCOUNT_WA, isGroup: false };

export const P19_RIG_PRINCIPALS = {
  MANU_WEBUI: derivePrincipal(BIND_MANU_WEBUI),
  MANU_WA: derivePrincipal(BIND_MANU_WA),
  LUCA_WA: derivePrincipal(BIND_LUCA_WA),
  STRANIERO_WA: derivePrincipal(BIND_STRANIERO_WA),
  C_TG: derivePrincipal(BIND_C_TG),
  SAME_TEXT_TG: derivePrincipal(BIND_SAME_TEXT_TG),
  SAME_TEXT_WA: derivePrincipal(BIND_MANU_WA),
} as const;

// ===========================================================================
// The independent invocation counter (the P17-BC14/W23 discipline).
// ===========================================================================

export interface P19InvocationRecord {
  readonly seq: number;
  readonly executionId: string;
  readonly tool: string;
  readonly label: string;
  readonly principalId: string;
  readonly at: number;
}

/** Append ONE record to the INDEPENDENT append-only invocation counter
 *  (a UNIQUE executionId per ACTUAL effect execution — the P17-BC14/W23
 *  discipline: the file count is NEVER the proof). */
export function appendP19Invocation(
  logPath: string,
  input: { tool: string; label: string; principalId: string; now: () => number },
): P19InvocationRecord {
  const seq = readP19Invocations(logPath).length + 1;
  const record: P19InvocationRecord = {
    seq,
    executionId: "p19-inv-" + String(seq) + "-" + randomBytes(6).toString("hex"),
    tool: input.tool,
    label: input.label,
    principalId: input.principalId,
    at: input.now(),
  };
  appendFileSync(logPath, JSON.stringify(record) + "\n");
  return record;
}

export function readP19Invocations(logPath: string): P19InvocationRecord[] {
  if (!existsSync(logPath)) return [];
  // Every line MUST parse (a partial / corrupt line THROWS — the counter
  // is the proof, NEVER the file count alone).
  return readFileSync(logPath, "utf8").split("\n").filter((l) => l.trim().length > 0).map((l) => JSON.parse(l) as P19InvocationRecord);
}

// ===========================================================================
// The rig
// ===========================================================================

export interface P19RigOptions {
  /** The gateway dataDir (the P17 policy store + the P19 registry + the
   *  invocation log all live under it — the SAME dataDir the gateway
   *  composition uses). */
  dataDir: string;
  /** Test seam: clock (default Date.now). */
  now?: () => number;
}

export interface P19SharedReadInput {
  /** The requesting principal's host-verified binding. */
  readonly binding: ChannelBinding;
  /** The SAME person's other-channel binding (the sharing target). */
  readonly targetBinding: ChannelBinding;
  /** The memory namespace (default "personal"). */
  readonly namespace?: string;
  /** The gated action (default "memory.read"). */
  readonly action?: string;
  /** The controlled-effect label: when PRESENT and BOTH gates pass, the
   *  controlled effect executes (the INDEPENDENT counter appends ONE
   *  record with a UNIQUE executionId). */
  readonly effectLabel?: string;
}

export interface P19SharedReadOutcome {
  /** Gate (a): the FROZEN channel gate admitted the action under the
   *  CURRENT P17 policy. */
  readonly admitted: boolean;
  /** Gate (b): the association sharing check holds (mayShareIdentities
   *  over the LIVE vector — the FROZEN default: NO association => NO
   *  sharing). */
  readonly shared: boolean;
  /** The controlled effect ACTUALLY executed (the INDEPENDENT counter). */
  readonly effectExecuted: boolean;
  readonly principalId: string;
  /** The P17 policy resolution state (the LIVE seam). */
  readonly policyState: P17SeamResolutionState;
  /** The FROZEN decision's associatedIdentities (the host-verified links
   *  ONLY — reported ONLY when the durable record exists). */
  readonly associatedIdentities: readonly string[];
  readonly memoryScopeKey?: string;
  readonly denial?: string;
  readonly reason: string;
  /** The P17 document version observed at this dispatch (observational). */
  readonly policyVersion: number;
  /** The P19 association resolution state + the document version observed
   *  at this dispatch (observational — the "live-read, never cached"
   *  correlation with the administration apply/revoke results). */
  readonly associationState: P19AssocResolutionState;
  readonly associationVersion: number;
}

export interface P19Rig {
  readonly dataDir: string;
  readonly invocationsLog: string;
  /** The P19 administration service (the P17 chain discipline: proposta
   *  -> anteprima -> apply CAS -> invalidation; revoca ESPlicita). */
  readonly admin: P19PersonaAdministrationService;
  /** The P17 LIVE document reader (a FRESH full load at EVERY call). */
  readonly readPolicyDocument: () => P17PolicyDocument;
  /** The P19 LIVE association reader (a FRESH full store load at EVERY
   *  dispatch — NEVER cached). */
  readonly readAssociations: () => P19AssociationResolution;
  /** Seed ONE P17 policy entry through the REAL CAS (the versioned
   *  document — the SAME discipline the administration surface uses). */
  seedPolicy(principalId: string, profile: P17Profile, policy: ChannelPolicy, operator: string): void;
  /** The governed shared-memory-read dispatch (the TWO gates observed). */
  dispatchSharedRead(input: P19SharedReadInput): P19SharedReadOutcome;
  /** Read the INDEPENDENT invocation counter. */
  invocations(): P19InvocationRecord[];
}

export function createP19Rig(opts: P19RigOptions): P19Rig {
  if (!opts || typeof opts.dataDir !== "string" || opts.dataDir.length === 0) {
    throw new Error("createP19Rig requires { dataDir }");
  }
  const now = opts.now ?? (() => Date.now());
  const invocationsLog = join(opts.dataDir, "invocations.jsonl");
  const admin = new P19PersonaAdministrationService({ dataDir: opts.dataDir, now });
  // The P17 policy store (the REAL primitive — the LIVE reader over the
  // SAME dataDir: <dataDir>/p17/admin-policy.json; a FRESH full load at
  // EVERY dispatch — the content hash is re-verified).
  const readP17 = () => new P17AdminPolicyStore({ dataDir: opts.dataDir, now }).read();
  const readAssociations = p19LiveAssociationReader(opts.dataDir);

  const seedPolicy = (principalId: string, profile: P17Profile, policy: ChannelPolicy, operator: string): void => {
    const store = new P17AdminPolicyStore({ dataDir: opts.dataDir, now });
    const doc = store.read();
    const id = "p19-rig-" + principalId.replace(/[^a-zA-Z0-9]/g, "-");
    const entries = [
      ...doc.entries.filter((e) => e.principalId !== principalId),
      { id, principalId, profile, policy },
    ];
    const outcome = store.applyIfVersion(doc.version, entries, operator);
    if (!outcome.applied) throw new Error("seedPolicy: CAS apply failed: " + outcome.reason);
  };

  const dispatchSharedRead = (input: P19SharedReadInput): P19SharedReadOutcome => {
    const ns = input.namespace ?? "personal";
    const action = input.action ?? "memory.read";
    // (1) the P17 LIVE policy resolution (NO cache).
    const resolution = p17GovernedResolution(readP17, input.binding);
    // (2) the P19 LIVE association reader (a FRESH full store load at
    //     EVERY dispatch — NEVER cached; the revocation between turns is
    //     honoured at the NEXT dispatch).
    const assocRes = readAssociations();
    // (3) the FROZEN governed seam — the `associations` vector POPULATED
    //     from the durable host-verified records ONLY (NEVER from message
    //     content or model input).
    const seam = p17GovernedChannelSeam({
      readDocument: readP17,
      binding: input.binding,
      associations: assocRes.associations,
      memoryNamespace: ns,
      memoryReadAction: "memory.read",
    });
    // (4) the FROZEN channel gate (the CURRENT policy — the SAME call the
    //     governed dispatch path makes: evaluateChannelAction(req,
    //     channelSeam.policy, channelSeam.associations ?? [])).
    const decision = evaluateChannelAction(
      {
        binding: input.binding,
        action,
        actionContract: { actionClass: "memory_read" },
        memoryNamespace: ns,
      },
      seam.policy,
      seam.associations ?? [],
    );
    // (5) the ASSOCIATION sharing check (gate b): the FROZEN
    //     mayShareIdentities over the LIVE vector — NO association =>
    //     the FROZEN isolation (not even textually identical identities).
    const shared = decision.admitted && mayShareIdentities(input.binding, input.targetBinding, seam.associations ?? []);
    // (6) the controlled effect (BOTH gates + the label) — the INDEPENDENT
    //     append-only counter with a UNIQUE executionId.
    let effectExecuted = false;
    if (input.effectLabel !== undefined && decision.admitted && shared) {
      appendP19Invocation(invocationsLog, { tool: action, label: input.effectLabel, principalId: decision.principalId, now });
      effectExecuted = true;
    }
    return {
      admitted: decision.admitted,
      shared,
      effectExecuted,
      principalId: decision.principalId,
      policyState: resolution.state,
      associatedIdentities: [...decision.associatedIdentities],
      ...(decision.memoryScopeKey !== undefined ? { memoryScopeKey: decision.memoryScopeKey } : {}),
      ...(decision.denial !== undefined ? { denial: String(decision.denial) } : {}),
      reason: decision.reason,
      policyVersion: resolution.version,
      associationState: assocRes.state,
      associationVersion: assocRes.version,
    };
  };

  return {
    dataDir: opts.dataDir,
    invocationsLog,
    admin,
    readPolicyDocument: readP17,
    readAssociations,
    seedPolicy,
    dispatchSharedRead,
    invocations: () => readP19Invocations(invocationsLog),
  };
}

/** Apply ONE association through the FULL P17 chain discipline (proposta
 *  -> anteprima -> apply CAS). Returns the apply result (the witness
 *  asserts the version advance + the disk bytes). */
export function applyP19Association(
  admin: P19PersonaAdministrationService,
  recordId: string,
  principal: string,
  associated: readonly string[],
  operator: string,
) {
  const proposal = admin.propose({ recordId, principal, associated }, operator);
  if (!proposal.ok) return proposal;
  const preview = admin.preview(proposal.value, operator);
  if (!preview.ok) return preview;
  return admin.apply(proposal.value, preview.value, operator);
}

/** Revoke ONE association through the FULL P17 chain discipline (revoca
 *  ESPlicita: preview -> apply CAS; the record becomes a durable
 *  tombstone — NEVER a silent deletion). */
export function revokeP19Association(
  admin: P19PersonaAdministrationService,
  recordId: string,
  operator: string,
) {
  const preview = admin.previewRevocation(recordId, operator);
  if (!preview.ok) return preview;
  return admin.applyRevocation(preview.value, operator);
}

// ===========================================================================
// P19-R02 (REV-G-001-76 authorized rework — tranches R01+R02, findings
// BC07/BC08): the W21/W22 HELPERS. APPEND-ONLY — every export above is
// UNCHANGED (the P19-A baseline witnesses ride the gate-ABSENT composition
// verbatim). THE TEST AUTHORITY SOURCE models the CURRENT P17
// administrative authority the gateway wires: the operator set is a GETTER
// RE-RESOLVED at EVERY call (the R07 discipline — no cache) and the
// revocation set is DURABLE (an append-only file over the SAME dataDir: a
// service restart re-reads it — NO implicit re-enablement).
// ===========================================================================

export interface P19TestAuthority {
  /** The authority source (the hooks + the effective-identities getter —
   *  the shape P19PersonaAdminOptions.authority consumes). */
  readonly source: {
    authorizeOperator: (operator: string) => { readonly ok: boolean; readonly code?: string; readonly reason?: string };
    authorizeBinding: (principal: string, associated: readonly string[]) => { readonly ok: boolean; readonly code?: string; readonly reason?: string };
    effectiveIdentities: () => readonly string[];
  };
  /** The durable revocation file path (observational — the witnesses read
   *  the DISK bytes). */
  readonly revocationFile: string;
  /** The host-authorized operator set (base + runtime grants MINUS the
   *  durable revocations — re-resolved at EVERY call). */
  effectiveIdentities(): readonly string[];
  /** Add ONE identity to the host-authorized set (runtime grant). */
  grant(operator: string): void;
  /** Revoke ONE identity DURABLY (append to the revocation file — a
   *  restart re-reads it; the revocation SURVIVES). */
  revoke(operator: string): void;
  /** The durable revocation log (observational). */
  revokedOperators(): readonly string[];
  /** The host-verified binding perimeter (the principals the
   *  authorizeBinding hook accepts). */
  verifiedPrincipals(): readonly string[];
  /** Add ONE principal to the host-verified binding perimeter. */
  verifyPrincipal(principal: string): void;
  /** Remove ONE principal from the host-verified binding perimeter (the
   *  verification change between preview and apply is honoured at the
   *  FRESH pre-persistence check). */
  unverifyPrincipal(principal: string): void;
}

export function createP19TestAuthority(
  dataDir: string,
  baseOperators: readonly string[],
  verifiedPrincipals: readonly string[],
): P19TestAuthority {
  if (!dataDir || typeof dataDir !== "string") throw new Error("createP19TestAuthority requires a dataDir");
  // The revocation file lives DIRECTLY under the dataDir (the dataDir is
  // test-created; NO extra directory construction — the rig's existing
  // imports stand UNCHANGED).
  const revocationFile = join(dataDir, "p19-test-authority-revocations.jsonl");
  const granted = new Set<string>(baseOperators);
  const verified = new Set<string>(verifiedPrincipals);

  /** The DURABLE revocation set (append-only file — a FRESH instance over
   *  the SAME dataDir re-derives it: NO implicit re-enablement). A
   *  CORRUPT file FAILS CLOSED (the hook throws => the service refuses). */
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

  const source = {
    authorizeOperator: (operator: string) => {
      // The REVOCATION set is re-read at EVERY call (a revocation between
      // preview and apply is honoured; a restart re-derives it).
      const revoked = readRevoked();
      if (revoked.includes(operator)) {
        return { ok: false, code: "administration_not_authorized", reason: "operator '" + operator + "' is DURABLY revoked (the revocation is authoritative — NO administration is derived, NO implicit re-enablement)" };
      }
      if (!granted.has(operator)) {
        return { ok: false, code: "administration_not_authorized", reason: "operator '" + operator + "' is not in the host-authorized identity set" };
      }
      return { ok: true };
    },
    authorizeBinding: (principal: string, associated: readonly string[]) => {
      // ONE UNIFORM refusal (NO oracle about the base configuration — the
      // P17 R07 discipline): an unknown / foreign / unverified principal
      // or associated identity is INDISTINGUISHABLE.
      if (!verified.has(principal) || associated.some((a) => !verified.has(a))) {
        return { ok: false, code: "binding_not_verified", reason: "the binding is NOT part of the host-verified binding perimeter (UNIFORM refusal — NO oracle)" };
      }
      return { ok: true };
    },
    effectiveIdentities: () => {
      const revoked = readRevoked();
      return [...granted].filter((id) => !revoked.includes(id)).sort();
    },
  };

  return {
    source,
    revocationFile,
    effectiveIdentities: () => source.effectiveIdentities(),
    grant: (operator) => { granted.add(operator); },
    revoke: (operator) => {
      appendFileSync(revocationFile, JSON.stringify({ operator, at: Date.now() }) + "\n", { mode: 0o600 });
    },
    revokedOperators: () => readRevoked(),
    verifiedPrincipals: () => [...verified],
    verifyPrincipal: (principal) => { verified.add(principal); },
    unverifyPrincipal: (principal) => { verified.delete(principal); },
  };
}
