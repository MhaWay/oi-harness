# WhatsApp linked device experiment

This opt-in prototype is isolated from gateway startup and the P13 benchmark.
Baileys is an unofficial WhatsApp Web client. Account restrictions or loss of
access are possible. Keep Meta Cloud API as a separate optional transport.

Run offline tests from the repository root with
`node --test experiments/whatsapp/bridge.test.mjs`. They use synthetic
socket events and require no dependency or real account. For isolated
development the optional socket factory uses @whiskeysockets/baileys
7.3.0 (import checked only). No workspace dependency or live pairing yet.

## Local policy

Supply grants() synchronously from owner-controlled state. Each row is an
exact match. Example for a member in a group, with synthetic IDs:

```json
[
  {"account":"1@s.whatsapp.net","sender":"2@lid","chat":"4@g.us","action":"chat","target":"4@g.us"},
  {"account":"1@s.whatsapp.net","sender":"2@lid","chat":"4@g.us","action":"reply","target":"4@g.us"},
  {"account":"1@s.whatsapp.net","sender":"2@lid","chat":"4@g.us","action":"tool:status","target":"spark"}
]
```

This authorizes the sender to ask for status in that room. Everyone in the
room can see replies. Only expose information authorized for that audience.
No wildcards or inherited DM privileges. Never derive identity from names,
text, mentions or quoted messages. Keep LID and phone IDs separate unless a
trusted mapping is verified. For a DM use the remote ID as both chat and
sender. For self-chat use the linked account for both. Self-chat and groups
require /oi followed by a space. Replies only go to the original chat.
Cross-chat forwarding is intentionally unavailable.

## Host contract and remaining work before enabling

1. Wire connect() to an authenticated local owner dashboard. Provide auth
   with a protected per-account key store, serialized saveCreds(), a silent
   logger, synchronous showQR(payloadOrNull) and onError(code). Render the
   QR locally, clear on null and never persist or log it. Pin the expected
   account before pairing. Handle close, restart after pairing, bounded
   reconnect, logout, key deletion and socket teardown in the host.
   detach() removes listeners only.
2. Bind turn() to a restricted OI principal. Partition memory and pending
   jobs by the supplied session key. Treat all input as untrusted. Do not
   pass owner credentials, raw socket or policy controls to the model.
   At dispatch require both canUse(canonicalTool, canonicalResource) and
   the existing gateway Authority check. Verify arguments, audience and
   device grants independently. Deny tools until this wiring is tested.
   canUse is a live policy predicate, not an execution adapter.
3. Add durable replay protection, per-session serialization, quotas and
   redacted audit before permitting effects. Current duplicate suppression
   is bounded and in-memory. Test stale events, revocation, restart, group
   changes, LID mapping and reply visibility with a dedicated test account.
4. Report QR pairing, whitelist enforcement and outstanding gateway work
   separately in the next OI review. Keep production disabled pending review.
