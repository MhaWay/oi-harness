// INT-C — S-D (INDEPENDENT VALIDATION) — controlled transport adapter +
// shared test scaffolding. TEST-ONLY: this file is NEVER production code
// (SPEC-C001 §3.7 rev.02: "at least ONE REAL effect, verifiable through a
// CONTROLLED TRANSPORT ... a test-only transport adapter records the side
// effect durably; the effect is verifiable by observation").
//
// Ownership: S-D owns this file + int-c-*.test.ts in packages/gateway/test/.
// Nothing else is touched. Node --experimental-strip-types discipline:
// NO enums, NO namespaces, NO constructor parameter properties.
//
// The ControlledTransport is the ONLY fake in the INT-C suite: it stands in
// for the DEVICE/VERIFIER TRANSPORT boundary (exactly as the B-003 INT-30
// suite faked transports, never the unit under test). The effect it records
// is DURABLE (append + fsync, JSONL) and the witness reads it back by
// INDEPENDENT OBSERVATION (fresh file read, never the in-memory state).

import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeSync,
  mkdtempSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ============================================================================
// Controlled effect record (durable, observable)
// ============================================================================

export interface ControlledEffectRecord {
  schemaVersion: "controlled-effect-v1";
  /** Monotonic per-ledger sequence (append order). */
  seq: number;
  transportId: string;
  /** The mission that applied the effect (by value — the frozen journal /
   *  presence stores reference mission ids by value only, R-4). */
  missionId: string;
  /** Stable effect reference (the observable resource/state change key). */
  effectRef: string;
  effectClass: "idempotent" | "non_idempotent";
  detail?: string;
  recordedAt: number;
}

/**
 * Test-only controlled transport: records effects DURABLY (append + fsync
 * before ack — the same discipline as the sibling stores) so the witness can
 * verify the effect by observation (independent read-back from disk).
 *
 * recordEffect NEVER simulates a verification that does not exist: the
 * record IS the effect ledger. Verification = readEffects()/effectCount().
 */
export class ControlledTransport {
  readonly transportId: string;
  readonly stateDir: string;
  #seqCache = -1;

  constructor(opts: { stateDir: string; transportId?: string }) {
    this.stateDir = opts.stateDir;
    this.transportId = opts.transportId ?? "controlled-transport-1";
    mkdirSync(this.stateDir, { recursive: true });
  }

  get path(): string {
    return join(this.stateDir, "controlled-effects.jsonl");
  }

  #nextSeq(): number {
    if (this.#seqCache === -1) {
      this.#seqCache = this.readEffects().length;
    }
    this.#seqCache += 1;
    return this.#seqCache;
  }

  /** Record ONE effect durably (append + fsync before ack). */
  recordEffect(input: {
    missionId: string;
    effectRef: string;
    effectClass?: "idempotent" | "non_idempotent";
    detail?: string;
  }): ControlledEffectRecord {
    const record: ControlledEffectRecord = {
      schemaVersion: "controlled-effect-v1",
      seq: this.#nextSeq(),
      transportId: this.transportId,
      missionId: String(input.missionId),
      effectRef: String(input.effectRef),
      effectClass: input.effectClass ?? "non_idempotent",
      detail: input.detail,
      recordedAt: Date.now(),
    };
    mkdirSync(this.stateDir, { recursive: true });
    const line = JSON.stringify(record) + "\n";
    // Durable append with fsync-before-ack (same discipline as the journal).
    const fd = openSync(this.path, "a");
    try {
      writeSync(fd, line);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    return record;
  }

  /** INDEPENDENT OBSERVATION: read the effect ledger fresh from disk. */
  readEffects(): ControlledEffectRecord[] {
    if (!existsSync(this.path)) return [];
    return readFileSync(this.path, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as ControlledEffectRecord);
  }

  /** How many times an effectRef has been applied (replay detection). */
  effectCount(effectRef: string): number {
    return this.readEffects().filter((r) => r.effectRef === effectRef).length;
  }

  /** Whether a specific (missionId, effectRef) was applied. */
  hasEffect(missionId: string, effectRef: string): boolean {
    return this.readEffects().some((r) => r.missionId === missionId && r.effectRef === effectRef);
  }
}

// ============================================================================
// Shared scaffolding
// ============================================================================

/** Fresh temp state dir per test. */
export function tmpDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/**
 * LOUD surface requirement (B-003 W09-R discipline: conditional skips are
 * FORBIDDEN — a missing mandatory surface must FAIL the test loudly, never
 * skip silently). Dynamically imports `spec` and asserts every required
 * named export exists. Returns the module when present; throws a named
 * failure naming the owner when the component is not landed / not exported.
 */
export async function requireSurface(
  spec: string,
  names: readonly string[],
  owner: string,
): Promise<Record<string, any>> {
  let mod: Record<string, any> | null = null;
  try {
    mod = (await import(spec)) as Record<string, any>;
  } catch (err) {
    throw new Error(
      "INT-C integration surface missing: module '" + spec + "' is not importable (" +
        String((err as Error)?.message ?? err) +
        "). Owner: " + owner + ". A missing mandatory surface FAILS loudly (conditional_test_skips: FORBIDDEN).",
    );
  }
  const missing: string[] = [];
  for (const n of names) {
    if (!(n in mod) || typeof (mod as any)[n] === "undefined") missing.push(n);
  }
  if (missing.length > 0) {
    throw new Error(
      "INT-C integration surface incomplete: '" + spec + "' is missing export(s) " +
        missing.join(", ") + ". Owner: " + owner +
        ". The component is not integration-ready; the test FAILS loudly, never skips.",
    );
  }
  return mod;
}

/** Read journal lines from a B-003 state dir (independent observation). */
export function journalLines(stateDir: string): any[] {
  const p = join(stateDir, "missions", "journal.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as any);
}

/** The FROZEN JournalKind set (mission-journal.ts @ cba634d). Tranche C must
 *  NEVER add kinds (R-4 / INT-C-N4): any kind outside this set is a violation. */
export const FROZEN_JOURNAL_KINDS: readonly string[] = [
  "opened",
  "dispatch_intent",
  "dispatch_settled",
  "effect_settled",
  "quarantined",
  "checkpoint",
  "resumed",
  "closed",
  "budget_committed",
  "reconciled",
];