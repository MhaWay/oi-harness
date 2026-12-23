/**
 * G001-P14-R15 — Memory AUTHORITY BEFORE context compilation (fail-closed).
 *
 * R15 (REV-G-001-45): the governed context memory read MUST be gated by an
 * EXPLICIT channel-authority decision evaluated BEFORE the context is
 * compiled. The gate is OPT-IN (channel.memoryAuthority): when PRESENT the
 * read is admitted ONLY through evaluateChannelAction (actionClass
 * "memory_read" + the declared namespace), so a namespace outside the
 * policy's readableMemory scope — or an absent policy — is an EXPLICIT
 * refusal and the turn acquires NOTHING (fail-closed). When ABSENT the
 * channel-scoped acquisition is UNCHANGED: the accepted R09 sender-memory
 * boundary is NOT reopened.
 *
 * Witnesses verify the ACTUAL provider payload (opt-in message capture):
 *  - W1: gate admitted (namespace readable + action whitelisted) => the fact
 *    reaches the provider;
 *  - W2: namespace NOT in readableMemory => fail-closed ZERO acquisition;
 *  - W3: absent policy => the authority check fails CLOSED => zero acquisition;
 *  - W4: gate ABSENT => the SAME out-of-scope policy that denies under W2
 *    still acquires, proving the gate is the opt-in control and the R09
 *    channel-scoped behaviour is preserved.
 *
 * Deterministic + isolated; frozen contracts A-F and the AUTH-06 dispatch
 * gate are NOT altered (the seam is additive and opt-in).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { memoryScopeKey } from "../src/core/channel-authority-p14.ts";
import { CHAT_SERVER_PY, runP04Chat } from "../../../scripts/tool-eval-p04-chatrun.mjs";

const SKIP = "Tool-Eval Bench 3.2 venv python prerequisite missing";
const BASE14 = { profile: "oi", scenarioId: "TC-14", provider: "controlled" };

const BINDING = { channel: "whatsapp", account: "acct-1", conversation: "priv-1", isGroup: false, sender: "alice-wa" };
const NS = "ns1";
const SCOPE_KEY = memoryScopeKey(BINDING, NS);
const FACT = "R15-SECRET-FACTOR-77";
const memorySeed = [{ subject: SCOPE_KEY, text: FACT }];
const base = { ...BASE14, profile: "legacy", governedContext: true };
const providerOpts = { scenarioScript: { sequence: [], finalAnswer: "ok" }, captureMessageContents: true };

const payloadOf = (run: any): string => JSON.stringify(run.measured?.providerRequestDetails ?? []);

test("R15-W1: gate ADMITTED (namespace in readableMemory + action whitelisted) => the governed memory read proceeds and the scoped fact reaches the ACTUAL provider payload", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const policy = { actionWhitelist: ["memory.read"], readableMemory: [NS] };
  const run = await runP04Chat({
    ...base,
    p14: { channel: { binding: BINDING, policy, memoryNamespace: NS, memoryAuthority: { readAction: "memory.read" } } },
    memorySeed,
    providerOpts,
  });
  assert.ok(payloadOf(run).includes(FACT), "gate admitted => the scoped fact is acquired into the context");
});

test("R15-W2: gate DENIED (namespace NOT in readableMemory) => fail-closed ZERO acquisition — the fact NEVER reaches the provider", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const policy = { actionWhitelist: ["memory.read"], readableMemory: ["other-ns"] };
  const run = await runP04Chat({
    ...base,
    p14: { channel: { binding: BINDING, policy, memoryNamespace: NS, memoryAuthority: { readAction: "memory.read" } } },
    memorySeed,
    providerOpts,
  });
  assert.ok(!payloadOf(run).includes(FACT), "out-of-scope namespace => explicit refusal => zero acquisition");
});

test("R15-W3: gate with ABSENT policy => the authority check fails CLOSED => ZERO acquisition", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const run = await runP04Chat({
    ...base,
    p14: { channel: { binding: BINDING, memoryNamespace: NS, memoryAuthority: { readAction: "memory.read" } } },
    memorySeed,
    providerOpts,
  });
  assert.ok(!payloadOf(run).includes(FACT), "absent policy => fail-closed zero acquisition");
});

test("R15-W4: gate ABSENT => the channel-scoped acquisition is UNCHANGED (R09 behaviour preserved): the SAME out-of-scope policy that denies under W2 still acquires because the opt-in gate is not active", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const policy = { actionWhitelist: ["memory.read"], readableMemory: ["other-ns"] };
  const run = await runP04Chat({
    ...base,
    p14: { channel: { binding: BINDING, policy, memoryNamespace: NS } },
    memorySeed,
    providerOpts,
  });
  assert.ok(payloadOf(run).includes(FACT), "gate absent => R09 channel-scoped acquisition unchanged");
});
