import { readFileSync, mkdirSync, existsSync } from "node:fs";
import { atomicWrite } from "./jsonfile.ts";
import { join } from "node:path";
import { randomBytes, randomUUID, randomInt, createHash, timingSafeEqual } from "node:crypto";

export interface PairedDevice {
  id: string;
  name: string;
  kind: "remote" | "mobile" | "local";
  scopes: string[];
  /** sha256 hex of the device secret (never the secret itself). */
  secretHash?: string;
  pairedAt: number;
  lastSeenAt?: number;
  revokedAt?: number;
  /** F-BC03 (localized hardening of the EXISTING pairing primitive — a
   *  SECOND store is FORBIDDEN): the DURABLE governance provenance —
   *  the timestamp at which this pairing was materialized WHILE the
   *  governed device surface was composed (Tranche F active). Set ONCE
   *  (monotonic; NEVER cleared — the non-downgrade discipline): the
   *  governance recognition reads THIS durable state and is INDEPENDENT
   *  of effect execution (a governed entity with ZERO persisted effects
   *  is still recognized; it is NEVER downgraded on restart / opt-in
   *  toggle). A pairing materialized under a NEVER-governed install is
   *  NEVER marked (the baseline stays bit-identical — row 1). */
  governedAt?: number;
}

export interface PairCode {
  code: string;
  kind: string;
  scopes: string[];
  createdAt: number;
  expiresAt: number;
  usedBy?: string;
  attempts?: number;
}

function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}
function safeEqualHex(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, "hex");
  const b = Buffer.from(bHex, "hex");
  return a.length === 32 && b.length === 32 && timingSafeEqual(a, b);
}

const MAX_CODE_ATTEMPTS = 8;

/** Authorize-and-pair store: 6-digit CSPRNG one-time codes redeem into device secrets (hashed at rest) with scopes. */
export class PairingStore {
  private devices = new Map<string, PairedDevice>();
  private codes = new Map<string, PairCode>();
  private dir: string;
  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(join(dir, "pairing"), { recursive: true, mode: 0o700 });
    this.#load();
    this.#save();
  }
  #file(name: string) { return join(this.dir, "pairing", name); }
  #load() {
    const dp = this.#file("devices.json");
    const cp = this.#file("codes.json");
    if (existsSync(dp)) for (const d of JSON.parse(readFileSync(dp, "utf-8")) as PairedDevice[]) {
      // migrate plaintext secrets from older versions to hashes-at-rest
      if (d.secret) { d.secretHash = hashSecret(String((d as unknown as { secret: string }).secret)); delete (d as unknown as { secret?: string }).secret; }
      this.devices.set(d.id, d);
    }
    if (existsSync(cp)) for (const c of JSON.parse(readFileSync(cp, "utf-8")) as PairCode[]) this.codes.set(c.code, c);
  }
  #save() {
    this.#saveDevices();
    this.#saveCodes();
  }
  // F-S04 (F-CE-16): the two store files are written through SEPARATE
  // atomic writes so the redemption ordering below can control the
  // persistence sequence. Each write stays the EXISTING atomicWrite
  // (tmp + fsync + rename — REUSED, never re-implemented).
  #saveDevices() {
    atomicWrite(this.#file("devices.json"), JSON.stringify([...this.devices.values()], null, 2), 0o600);
  }
  #saveCodes() {
    atomicWrite(this.#file("codes.json"), JSON.stringify([...this.codes.values()], null, 2), 0o600);
  }
  createCode(opts: { kind?: string; scopes?: string[]; ttlMinutes?: number } = {}): PairCode {
    const code = String(randomInt(100000, 1_000_000));
    const now = Date.now();
    const c: PairCode = {
      code,
      kind: opts.kind ?? "remote",
      scopes: opts.scopes ?? ["read", "write"],
      createdAt: now,
      expiresAt: now + (opts.ttlMinutes ?? 10) * 60_000,
    };
    this.codes.set(code, c);
    this.#save();
    return c;
  }
  redeem(code: string, name: string): { device: PairedDevice; secret: string } {
    const c = this.codes.get(code);
    if (!c) throw new Error("invalid pairing code");
    if (c.usedBy) throw new Error("pairing code already used");
    if (Date.now() > c.expiresAt) { this.codes.delete(code); this.#save(); throw new Error("pairing code expired"); }
    if ((c.attempts ?? 0) >= MAX_CODE_ATTEMPTS) { this.codes.delete(code); this.#save(); throw new Error("too many failed attempts — code invalidated"); }
    const secret = randomBytes(24).toString("hex");
    const dev: PairedDevice = {
      id: randomUUID().slice(0, 8),
      name: name || "device",
      kind: c.kind as PairedDevice["kind"],
      scopes: c.scopes,
      secretHash: hashSecret(secret),
      pairedAt: Date.now(),
    };
    // F-S04 (F-CE-16): hardened redemption ordering — the code
    // consumption is persisted BEFORE the device materialization, so an
    // interrupted redemption can NEVER produce a second usable
    // materialization: a partial state consumes the code without
    // materializing ANY device (a conservative loss — a fresh code
    // re-issues the pairing), never a double materialization. A
    // persistence failure rolls the in-memory state back and
    // propagates: NO false attestation of pairing.
    const prevUsedBy = c.usedBy;
    c.usedBy = dev.id;
    this.devices.set(dev.id, dev);
    try {
      this.#saveCodes();
      this.#saveDevices();
    } catch (err) {
      if (prevUsedBy === undefined) delete c.usedBy; else c.usedBy = prevUsedBy;
      this.devices.delete(dev.id);
      throw err;
    }
    return { device: dev, secret };
  }
  /** Failed-redeem bookkeeping (brute-force guard): unknown/wrong code bumps attempts. */
  noteBadCode(code: string): void {
    const c = this.codes.get(code);
    if (!c || c.usedBy) return;
    c.attempts = (c.attempts ?? 0) + 1;
    if (c.attempts >= MAX_CODE_ATTEMPTS) this.codes.delete(code);
    this.#save();
  }
  auth(secret: string): PairedDevice | undefined {
    if (!secret) return undefined;
    const want = hashSecret(secret);
    for (const d of this.devices.values()) {
      if (!d.revokedAt && d.secretHash && safeEqualHex(d.secretHash, want)) {
        d.lastSeenAt = Date.now(); this.#save(); return d;
      }
    }
    return undefined;
  }
  get(id: string): PairedDevice | undefined { return this.devices.get(id); }
  list(): PairedDevice[] { return [...this.devices.values()]; }
  scopesFor(id: string): string[] { return this.devices.get(id)?.scopes ?? []; }
  revoke(id: string): void {
    const d = this.devices.get(id);
    if (!d) return;
    // F-S04 (F-CE-16): hardened revocation — the durable representation
    // (revokedAt + secret deletion) is persisted through the devices
    // record ONLY (revocation never changes the codes file). A
    // persistence failure rolls the in-memory mutation back and
    // propagates: NO false attestation of a durable revocation — a
    // revocation that could NOT be persisted is NEVER presented as
    // durable (the caller retries; until a revocation succeeds the
    // device is honestly reported as NOT revoked).
    const hadRevokedAt = d.revokedAt;
    const hadSecretHash = d.secretHash;
    d.revokedAt = Date.now();
    delete d.secretHash;
    try {
      this.#saveDevices();
    } catch (err) {
      if (hadRevokedAt === undefined) delete d.revokedAt; else d.revokedAt = hadRevokedAt;
      if (hadSecretHash !== undefined) d.secretHash = hadSecretHash;
      throw err;
    }
  }
  touch(id: string): void { const d = this.devices.get(id); if (d) { d.lastSeenAt = Date.now(); this.#save(); } }
  /** F-BC03 (localized hardening of the EXISTING PairingStore primitive):
   *  the DURABLE governance provenance of ONE pairing — set ONCE
   *  (monotonic; NEVER cleared — the non-downgrade discipline) while the
   *  governed device surface is composed. A persistence failure rolls
   *  the mutation back and propagates (NO false attestation of durable
   *  governance provenance — the F-S04 write discipline). Returns false
   *  when the record is absent or already marked (idempotent). */
  markGoverned(id: string): boolean {
    const d = this.devices.get(id);
    if (!d || d.governedAt !== undefined) return false;
    d.governedAt = Date.now();
    try {
      this.#saveDevices();
    } catch (err) {
      delete d.governedAt;
      throw err;
    }
    return true;
  }
}

/** Minimal method -> scope policy map for device-originated RPC. */
export const SCOPE_FOR_METHOD: Record<string, string> = {
  "memory.add": "write",
  "memory.consolidate": "write",
  "memory.forget": "write",
  "sessions.archive": "write",
  "device.tools.offer": "write",
  "device.tools.call": "write",
  // F-001 Tranche F phase 3 (additive): the device ambient event ingress —
  // emission creates a durable host record => the "write" scope of the
  // EXISTING hierarchy (admin >= write >= read); an UNMAPPED method would be
  // "*" fail-closed (the F-CE-08 discipline).
  "device.ambient.emit": "write",
  "tools.respond": "read",
  "tools.pending": "read",
  "grants.list": "read",
  "grants.revoke": "admin",
  "sessions.append": "write",
  "sessions.delete": "write",
  "sessions.rename": "write",
  "sessions.search": "read",
  "sessions.export": "read",
  "sessions.pin": "write",
  "chat.send": "write",
  "chat.abort": "write",
  "chat.regenerate": "write",
  "chat.history": "read",
  // UI-C-BC03 (additive): the governed personal-session read surfaces —
  // the READ scope of the EXISTING hierarchy (the SAME scope chat.history
  // rides). The handler-level authority re-evaluation is the enforcement
  // boundary (the READ-ONLY reader resolution NEVER creates state; a
  // revoked / unresolvable principal is REFUSED; the principal comes
  // EXCLUSIVELY from the real auth context). Seam ABSENT => the methods
  // DO NOT EXIST (the entry is inert; baseline byte-identical).
  "chat.personal.status": "read",
  "chat.personal.history": "read",
  // OI-CONT-001 M01 (additive): the governed timeline projection is a
  // READ surface reachable by an authenticated paired device (host-derived
  // principal) — owner-scope verification inside the projection remains the
  // gate. UNMAPPED would fall to "*" fail-closed (F-CE-08 discipline).
  "timeline.query": "read",
  "schedule.create": "write",
  "schedule.remove": "write",
  "schedule.runNow": "write",
  "schedule.setDisabled": "write",
  "schedule.list": "read",
  "agents.spawn": "write",
  "agents.kill": "admin",
  "settings.save": "admin",
  "auth.setPassword": "admin",
  "auth.sessions.list": "admin",
  "auth.sessions.revoke": "admin",
  "auth.oauth.set": "admin",
  "auth.oauth.remove": "admin",
  "settings.get": "read",
  "logs.tail": "read",
  "logs.stats": "read",
  "logs.resolve": "write",
  "cache.stats": "read",
  "cache.clear": "admin",
  "backup.run": "admin",
  "backup.list": "admin",
  "backup.restore": "admin",
  "doctor.run": "admin",
  "monitor.status": "read",
  "monitor.check": "read",
  "monitor.add": "admin",
  "monitor.remove": "admin",
  "monitor.enable": "admin",
  "alerts.list": "read",
  "alerts.ack": "write",
  "voice.get": "read",
  "voice.probe": "read",
  "voice.speak": "write",
  "voice.asr": "write",
  "self.update": "admin",
  "sessions.list": "read",
  "sessions.get": "read",
  "sessions.create": "write",
  "memory.list": "read",
  "memory.search": "read",
  "agents.list": "read",
  "agents.get": "read",
  "devices.list": "read",
  "device.info": "read",
  "device.tools.list": "read",
  "models.fetch": "read",
  "models.test": "write",
  "voice.save": "admin",
  "auth.setTokenLogin": "admin",
  "device.exec": "admin",
  "device.fs.read": "read",
  "device.fs.write": "admin",
  "pairing.code": "admin",
  "pairing.create": "admin",
  "pairing.redeem": "read",
  "pairing.list": "admin",
  "pairing.revoke": "admin",
"pairing.qr": "admin",
  "devices.profile": "admin",
  "devices.forget": "admin",
  "initiative.create": "admin",
  "initiative.list": "read",
  "initiative.remove": "admin",
  "initiative.setEnabled": "admin",
  "initiative.emit": "write",
  "initiative.fires": "read",
  "projects.list": "read",
  "projects.create": "admin",
  "projects.update": "write",
  "projects.remove": "admin",
  "projects.linkSession": "write",
  "self.info": "read",
  "connections.list": "read",
  "connections.upsert": "admin",
  "connections.remove": "admin",
};
