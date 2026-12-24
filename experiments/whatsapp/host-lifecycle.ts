/**
 * G001-P16-C (HC-01) — WHATSAPP QR-BRIDGE HOST LIFECYCLE (EXPERIMENTAL,
 * OFFLINE). The HOST-SIDE half of the frozen P15-C host contract:
 * protected per-account key store, serialized saveCreds, silent logger,
 * LOCAL-only QR rendering, explicit stop codes, bounded reconnect +
 * logout + key deletion + socket teardown policy, and the expected
 * linked account pinned BEFORE pairing.
 *
 * REUSE-FIRST: this module NEVER re-implements the bridge. The PR#5
 * bridge (bridge.mjs — PRESERVED byte-identically) keeps its own
 * pin + mismatch-detach enforcement; this module supplies the host
 * obligations around it (HC-01.2..HC-01.4). The bridge's connect()
 * is NEVER executed here: every witness runs against a CONTROLLED
 * TRANSPORT DOUBLE (synthetic socket events; no network; the Baileys
 * client library is never imported and never installed).
 *
 * detach() removes listeners only — it is NOT a teardown. The teardown
 * policy (socket end + key deletion on logout) is HOST-side and lives
 * in HostStopPolicy below.
 *
 * Node --experimental-strip-types: NO enums, NO namespaces, NO
 * constructor parameter properties. EXPERIMENTAL ONLY — never imported
 * by the gateway production path.
 */

import * as fs from "node:fs";
import * as path from "node:path";

// --------------------------------------------------------------------------
// Account pin (HC-01.4): the expected linked account is PINNED BEFORE
// pairing. The bridge's createBridge throws on an invalid account JID
// and attach().active() refuses a mismatched linked account at `open`
// (mismatch-detach); the host validates the pin itself so an invalid
// pin NEVER reaches the bridge.
// --------------------------------------------------------------------------

/** The person-JID shape the bridge accepts (mirrors bridge.mjs person();
 *  the host uses it ONLY to pin the account BEFORE pairing — the host
 *  layer NEVER infers group-ness or sender identity from JID shape). */
export const PERSON_JID_RE = /^[0-9]+@(s\.whatsapp\.net|lid)$/;

export class HostLifecycleError extends Error {}

/** Pin the expected linked account. Throws on an invalid account JID
 *  (the same refusal the bridge's createBridge makes — the host pins
 *  FIRST so the invalid pin never reaches the bridge). */
export function pinExpectedAccount(account: unknown): string {
  if (typeof account !== "string" || !PERSON_JID_RE.test(account)) {
    throw new HostLifecycleError("host: the expected linked account MUST be a valid person JID pinned BEFORE pairing (fail closed)");
  }
  return account;
}

// --------------------------------------------------------------------------
// Protected per-account key store (HC-01.2)
// --------------------------------------------------------------------------

/** The protected per-account key store: a 0o700 directory holding ONE
 *  0o600 file per account. Fail-closed: a corrupt key file THROWS (it
 *  is NEVER silently treated as absent — an absent file is absent, a
 *  corrupt file is an error). */
export class HostKeyStore {
  readonly #dir: string;
  readonly #account: string;
  readonly #file: string;

  constructor(opts: { dir: string; account: string }) {
    if (!isObj(opts)) throw new HostLifecycleError("HostKeyStore requires an options object");
    this.#account = pinExpectedAccount(opts.account);
    this.#dir = String(opts.dir ?? "");
    if (!this.#dir) throw new HostLifecycleError("HostKeyStore requires a state directory");
    this.#file = path.join(this.#dir, this.#account.replace(/[^0-9A-Za-z._-]/g, "_") + ".auth.json");
  }

  get file(): string { return this.#file; }
  get account(): string { return this.#account; }

  /** Ensure the protected directory (0o700). */
  ensureDir(): void {
    fs.mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(this.#dir, 0o700); } catch { /* best-effort hardening */ }
  }

  /** Load the auth state. ABSENT file => null. CORRUPT file => THROW
   *  (fail closed; never silently absent). */
  load(): unknown | null {
    if (!fs.existsSync(this.#file)) return null;
    const raw = fs.readFileSync(this.#file, "utf-8");
    try {
      return JSON.parse(raw);
    } catch {
      throw new HostLifecycleError("host: the account key file is CORRUPT — refusing (fail closed; never silently absent)");
    }
  }

  /** Persist the auth state atomically with mode 0o600. */
  save(state: unknown): void {
    this.ensureDir();
    const data = JSON.stringify(state ?? null);
    const tmp = this.#file + ".tmp-" + process.pid;
    fs.writeFileSync(tmp, data, { mode: 0o600 });
    try { fs.chmodSync(tmp, 0o600); } catch { /* best-effort hardening */ }
    fs.renameSync(tmp, this.#file);
  }

  /** Logout: DELETE the key material (host-side; HC-01.4). */
  delete(): void {
    try { fs.rmSync(this.#file, { force: true }); } catch { /* already absent */ }
  }
}

// --------------------------------------------------------------------------
// Serialized saveCreds (HC-01.2): ONE concurrent write at a time
// --------------------------------------------------------------------------

/** Serialize credential persistence: every write rides ONE promise
 *  chain (one concurrent write at a time; order preserved; the
 *  in-flight/maxConcurrent counters are the witness surface). */
export function createSerializedCredsWriter(save: (state: unknown) => unknown): {
  write(state: unknown): Promise<void>;
  inFlight: number;
  maxConcurrent: number;
  writes: number;
} {
  let tail: Promise<void> = Promise.resolve();
  let inFlight = 0;
  let maxConcurrent = 0;
  let writes = 0;
  return {
    write(state: unknown): Promise<void> {
      const next = tail.then(async () => {
        inFlight++;
        writes++;
        if (inFlight > maxConcurrent) maxConcurrent = inFlight;
        try {
          await save(state);
        } finally {
          inFlight--;
        }
      });
      tail = next.catch(() => undefined);
      return next;
    },
    get inFlight() { return inFlight; },
    get maxConcurrent() { return maxConcurrent; },
    get writes() { return writes; },
  };
}

// --------------------------------------------------------------------------
// Silent logger (HC-01.2): SILENT w.r.t. credentials + QR payloads
// --------------------------------------------------------------------------

/** The host logger handed to the bridge's connect() (when it is ever
 *  executed — it is NEVER executed in tests). It records ONLY the level
 *  name: credential material and QR payloads are NEVER logged, because
 *  the message content is NEVER recorded at all. */
export function createSilentHostLogger(): {
  levels: string[];
  trace(msg?: unknown): void;
  debug(msg?: unknown): void;
  info(msg?: unknown): void;
  warn(msg?: unknown): void;
  error(msg?: unknown): void;
  child(bind?: unknown): { trace(msg?: unknown): void; debug(msg?: unknown): void; info(msg?: unknown): void; warn(msg?: unknown): void; error(msg?: unknown): void };
} {
  const levels: string[] = [];
  const emit = (level: string, _msg?: unknown): void => { levels.push(level); };
  const child = (): { trace(msg?: unknown): void; debug(msg?: unknown): void; info(msg?: unknown): void; warn(msg?: unknown): void; error(msg?: unknown): void } => ({
    trace: (m) => emit("trace", m),
    debug: (m) => emit("debug", m),
    info: (m) => emit("info", m),
    warn: (m) => emit("warn", m),
    error: (m) => emit("error", m),
  });
  return { levels, trace: (m) => emit("trace", m), debug: (m) => emit("debug", m), info: (m) => emit("info", m), warn: (m) => emit("warn", m), error: (m) => emit("error", m), child };
}

// --------------------------------------------------------------------------
// LOCAL-only QR rendering (HC-01.3): synchronous, cleared on null,
// never persisted, never logged
// --------------------------------------------------------------------------

/** The host QR renderer. showQR(payloadOrNull) is SYNCHRONOUS: a
 *  non-null payload is held IN MEMORY ONLY (rendered locally); null
 *  CLEARS it. Nothing is written to disk and nothing is logged — the
 *  rendered count / cleared count / current payload are the witness
 *  surface. */
export function createLocalQrRenderer(): {
  showQR(payload: string | null): void;
  current(): string | null;
  renders: number;
  clears: number;
} {
  let current: string | null = null;
  let renders = 0;
  let clears = 0;
  return {
    showQR(payload: string | null): void {
      if (payload === null) {
        current = null;
        clears++;
        return;
      }
      current = payload;
      renders++;
    },
    current(): string | null { return current; },
    get renders() { return renders; },
    get clears() { return clears; },
  };
}

// --------------------------------------------------------------------------
// Stop policy (HC-01.3/HC-01.4): explicit stop codes, bounded reconnect,
// logout + key deletion + socket teardown
// --------------------------------------------------------------------------

/** The explicit stop codes the host recognizes. The bridge's attach()
 *  emits 'whatsapp_bridge_stopped' via onError (silent failure is
 *  forbidden); the host records EVERY code explicitly. */
export const HOST_STOP_CODES = {
  BRIDGE_STOPPED: "whatsapp_bridge_stopped",
  RECONNECT_BUDGET_EXHAUSTED: "whatsapp_reconnect_budget_exhausted",
  LOGOUT: "whatsapp_logout",
} as const;

export interface HostStopPolicyOptions {
  /** The protected key store (logout deletes the key material). */
  keyStore?: HostKeyStore;
  /** The live socket double (teardown ends it). detach() is NOT a
   *  teardown: the listener removal is the bridge's; the socket end is
   *  the host's. */
  socket?: { end(): void };
  /** Bounded reconnect budget (default 3). */
  maxReconnects?: number;
  /** The reconnect action the host performs (test seam: records calls). */
  reconnect?: (attempt: number) => void;
  /** The explicit stop-code sink (the host NEVER fails silently). */
  onStopped?: (code: string, attempt: number) => void;
}

/** The host-side lifecycle policy: records every explicit stop code,
 *  bounds reconnects (a budget exhaustion is an EXPLICIT terminal
 *  code), and owns logout (key deletion + socket teardown). */
export class HostStopPolicy {
  #keyStore: HostKeyStore | undefined;
  #socket: { end(): void } | undefined;
  #maxReconnects: number;
  #reconnect: ((attempt: number) => void) | undefined;
  #onStopped: ((code: string, attempt: number) => void) | undefined;
  #stops: number = 0;
  #reconnects: number = 0;
  #terminal = false;
  #loggedOut = false;
  #tornDown = false;
  readonly codes: string[] = [];

  constructor(opts: HostStopPolicyOptions = {}) {
    this.#keyStore = opts.keyStore;
    this.#socket = opts.socket;
    this.#maxReconnects = typeof opts.maxReconnects === "number" && opts.maxReconnects >= 0 ? opts.maxReconnects : 3;
    this.#reconnect = opts.reconnect;
    this.#onStopped = opts.onStopped;
  }

  get stops(): number { return this.#stops; }
  get reconnects(): number { return this.#reconnects; }
  get terminal(): boolean { return this.#terminal; }
  get loggedOut(): boolean { return this.#loggedOut; }
  get tornDown(): boolean { return this.#tornDown; }

  /** Record an explicit bridge stop code (HC-01.3: silent failure is
   *  forbidden — EVERY code is recorded). Bounded reconnect: within
   *  budget the host reconnects; beyond it the stop is EXPLICITLY
   *  terminal with its own code. */
  handleBridgeStop(code: string): "reconnecting" | "terminal" {
    if (this.#loggedOut) {
      // A logout is deliberate: the stop is recorded, never reconnected.
      this.#stops++;
      this.codes.push(code);
      this.#onStopped?.(code, this.#stops);
      return "terminal";
    }
    this.#stops++;
    this.codes.push(code);
    this.#onStopped?.(code, this.#stops);
    if (this.#reconnects < this.#maxReconnects) {
      this.#reconnects++;
      this.#reconnect?.(this.#reconnects);
      return "reconnecting";
    }
    this.#terminal = true;
    this.codes.push(HOST_STOP_CODES.RECONNECT_BUDGET_EXHAUSTED);
    this.#onStopped?.(HOST_STOP_CODES.RECONNECT_BUDGET_EXHAUSTED, this.#stops);
    return "terminal";
  }

  /** Logout (HC-01.4): delete the key material + tear down the socket.
   *  Idempotent; terminal (a logged-out host NEVER reconnects). */
  logout(): void {
    if (this.#loggedOut) return;
    this.#loggedOut = true;
    this.#terminal = true;
    this.codes.push(HOST_STOP_CODES.LOGOUT);
    this.#onStopped?.(HOST_STOP_CODES.LOGOUT, this.#stops);
    this.#keyStore?.delete();
    this.teardown();
  }

  /** Socket teardown (HC-01.4): end the socket. detach() (the bridge's)
   *  removes listeners only — this is the HOST-side teardown. */
  teardown(): void {
    if (this.#tornDown) return;
    this.#tornDown = true;
    this.#socket?.end();
  }
}

function isObj(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}
