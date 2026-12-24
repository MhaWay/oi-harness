/**
 * G001-P14-R15/R20 — Memory AUTHORITY is MANDATORY on the active governed
 * channel path (fail-closed).
 *
 * R15 (REV-G-001-45) introduced the opt-in channel-authority gate
 * (channel.memoryAuthority). R20 (REV-G-001-47) CLOSES the finding that the
 * gate was OPTIONAL: on the ACTIVE governed channel path memory authority is
 * MANDATORY. The governed memory read is admitted ONLY through
 * evaluateChannelAction (actionClass "memory_read" + the declared namespace)
 * with a declared gate. An explicit denial, an absent/unreadable policy, an
 * ABSENT gate, or an ABSENT namespace ALL yield ZERO acquisition. The opt-in
 * governs activation of the P14 feature; once the governed path is active its
 * guarantees are not optional. Disabling P14 restores the frozen baseline
 * unchanged (the seam is additive; frozen contracts A-F and the AUTH-06
 * dispatch gate are NOT altered).
 *
 * R20 closure matrix (each witness verifies the ACTUAL provider payload via
 * opt-in message capture):
 *  - W1: gate PRESENT + valid policy (namespace readable + action whitelisted)
 *    => the authorized read proceeds; the scoped fact reaches the provider;
 *  - W2: gate PRESENT + namespace NOT in readableMemory => explicit refusal =>
 *    fail-closed ZERO acquisition;
 *  - W3: gate PRESENT + ABSENT policy => the authority check fails CLOSED =>
 *    zero acquisition;
 *  - W4 (R20): gate ABSENT => the SAME out-of-scope policy that denies under
 *    W2 now yields ZERO privileged acquisition (authority is mandatory once
 *    the governed path is active — the R15-W4 "gate absent still acquires"
 *    behaviour is REMOVED);
 *  - W5 (R20): namespace ABSENT => fail-closed ZERO acquisition (the declared
 *    namespace is the scope anchor).
 * Matrix row 1 (P14 fully disabled => frozen baseline) is STRUCTURAL: the R20
 * change lives strictly inside the `governed && channelSeam` branch, so with
 * P14 absent the code path is never reached and the baseline is unchanged.
 *
 * Deterministic + isolated.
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

test("R20-W4: gate ABSENT => MANDATORY authority => ZERO privileged acquisition (the SAME out-of-scope policy that denies under W2 no longer acquires; the fact NEVER reaches the provider)", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const policy = { actionWhitelist: ["memory.read"], readableMemory: ["other-ns"] };
  const run = await runP04Chat({
    ...base,
    p14: { channel: { binding: BINDING, policy, memoryNamespace: NS } },
    memorySeed,
    providerOpts,
  });
  assert.ok(!payloadOf(run).includes(FACT), "gate absent => zero privileged acquisition (R20: authority is mandatory on the active governed path)");
});

test("R20-W5: namespace ABSENT => fail-closed ZERO acquisition (the declared namespace is the scope anchor; no namespace => no scoped read)", async (t) => {
  if (!existsSync(CHAT_SERVER_PY)) { t.skip(SKIP); return; }
  const policy = { actionWhitelist: ["memory.read"], readableMemory: [NS] };
  const run = await runP04Chat({
    ...base,
    p14: { channel: { binding: BINDING, policy, memoryAuthority: { readAction: "memory.read" } } },
    memorySeed,
    providerOpts,
  });
  assert.ok(!payloadOf(run).includes(FACT), "namespace absent => fail-closed zero acquisition");
});
