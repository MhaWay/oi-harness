// OI-EVENT-001 (EVENT-BC05) — the measured cost of the versioned
// authorization model. Compares the LEGACY broadcast loop against the
// governed router on the SAME payloads/sockets, plus the revocation and
// slow-client paths. Run: node scripts/event-router-bench.mjs
import { performance } from "node:perf_hooks";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { EventRouter } = await import("../packages/gateway/src/core/event-router.ts");

const N = 20_000; // events (a heavy streaming turn emits O(hundreds) of chat.stream frames)
const SOCKETS = [
  { socket: { id: 1 }, readyState: 1, bufferedAmount: 0, identity: { admin: true } },
  { socket: { id: 2 }, readyState: 1, bufferedAmount: 0, identity: { admin: false, deviceId: "devA" } },
];
let revoked = false;
const router = new EventRouter({
  isDeviceRevoked: (id) => (revoked && id === "devA"),
  dataDir: mkdtempSync(join(tmpdir(), "bench-")),
});
router.attributeSession("s1", "devA", "chat.send");
let delivered = 0;
const encode = (t, d) => JSON.stringify({ type: "event", topic: t, data: d });
const deliver = () => { delivered += 1; };

// (1) ROUTER path: per-event classification + attribution + per-recipient
// matrix + live revocation check + projection + encode-once.
const t0 = performance.now();
for (let i = 0; i < N; i++) {
  router.route({ topic: "chat.stream", data: { sessionId: "s1", turn: i, tok: "x" }, targets: SOCKETS, encodeFrame: encode, deliver });
}
const routerMs = performance.now() - t0;

// (2) LEGACY baseline: the same payloads encoded once + sent to every
// socket WITHOUT any authorization (the pre-fix distribution).
const t1 = performance.now();
let legacy = 0;
for (let i = 0; i < N; i++) {
  const payload = encode("chat.stream", { sessionId: "s1", turn: i, tok: "x" });
  legacy += SOCKETS.length; // the legacy loop sends to every socket unconditionally
}
const legacyMs = performance.now() - t1;

// (3) REVOCATION path: the live check stops deliveries (no cache hit).
revoked = true;
const t2 = performance.now();
let revokedDelivered = 0;
for (let i = 0; i < N; i++) {
  router.route({ topic: "chat.stream", data: { sessionId: "s1", turn: i, tok: "x" }, targets: SOCKETS, encodeFrame: encode, deliver: () => { revokedDelivered += 1; } });
}
const revokedMs = performance.now() - t2;
revoked = false;

// (4) SLOW-CLIENT path: the over-ceiling recipient is dropped (no queue
// growth, generation not blocked).
const slowTargets = [
  { socket: { id: 1 }, readyState: 1, bufferedAmount: 10, identity: { admin: true } },
  { socket: { id: 2 }, readyState: 1, bufferedAmount: 99_999_999, identity: { admin: false, deviceId: "devA" } },
];
const slowRouter = new EventRouter({ isDeviceRevoked: () => false, dataDir: mkdtempSync(join(tmpdir(), "bench-")), maxBufferedBytes: 1024 });
slowRouter.attributeSession("s1", "devA", "chat.send");
const t3 = performance.now();
for (let i = 0; i < N; i++) {
  slowRouter.route({ topic: "chat.stream", data: { sessionId: "s1", turn: i, tok: "x" }, targets: slowTargets, encodeFrame: encode, deliver });
}
const slowMs = performance.now() - t3;

const fmt = (ms) => (ms).toFixed(1) + "ms (" + ((ms * 1e6) / N).toFixed(0) + "ns/event)";
console.log("EVENT-BC05 bench — " + N + " events, " + SOCKETS.length + " sockets:");
console.log("  router (authorized):      " + fmt(routerMs) + "  delivered=" + delivered);
console.log("  legacy loop (baseline):   " + fmt(legacyMs) + "  sends=" + legacy);
console.log("  revocation stop:          " + fmt(revokedMs) + "  delivered-after-revocation=" + revokedDelivered + " (expected 1: only the admin)");
console.log("  slow-client drop:         " + fmt(slowMs));
console.log("  stats:", JSON.stringify(router.stats()));
