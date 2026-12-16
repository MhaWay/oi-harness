// Tranche E — Telegram adapter credential-validation hardening.
// The adapter must refuse absent, empty, whitespace-only and non-string bot
// credentials at construction (fail closed; no real-platform activation is
// simulated). Complements the E-CE14 credential-refusal coverage with a
// dedicated regression guard for the whitespace-only case.
//
// Run: node --experimental-strip-types --no-warnings --test --test-reporter=spec --test-force-exit packages/gateway/test/ordis-telegram-credential.test.ts

import { test } from "node:test";
import * as assert from "node:assert/strict";
import { TelegramChannelAdapter } from "../src/plugins/telegram/telegram-adapter.ts";

// developmentOnly:true passes the opt-in gate; the credential check is the NEXT
// gate, so an invalid credential refuses HERE (fail closed) before any
// transport/bindingStore/eventLog/stateDir wiring is required.
function constructWithToken(botToken: string): void {
  new TelegramChannelAdapter({ developmentOnly: true, botToken });
}

test("credential: an EMPTY botToken refuses construction", () => {
  assert.throws(() => constructWithToken(""), /credential is required/i);
});

test("credential: a WHITESPACE-ONLY botToken refuses construction (hardening)", () => {
  assert.throws(() => constructWithToken("   "), /credential is required/i);
  assert.throws(() => constructWithToken("\t\n "), /credential is required/i);
  assert.throws(() => constructWithToken(" \t\r\n "), /credential is required/i);
});

test("credential: a NON-STRING botToken refuses construction", () => {
  assert.throws(() => constructWithToken(null as unknown as string), /credential is required/i);
  assert.throws(() => constructWithToken(123 as unknown as string), /credential is required/i);
  assert.throws(() => constructWithToken(undefined as unknown as string), /credential is required/i);
});

test("credential: a VALID botToken is NOT refused by the credential gate", () => {
  // A valid token passes the credential gate; construction then requires the
  // transport/binding/eventLog/stateDir wiring (covered by the adapter tests).
  // We assert only that the CREDENTIAL gate does not refuse a valid token.
  let credentialRefusal = false;
  try {
    constructWithToken("123456:ABC-def-valid-looking-token");
  } catch (err) {
    if (/credential is required/i.test(String((err as Error).message))) credentialRefusal = true;
  }
  assert.equal(credentialRefusal, false, "a valid token must NOT be refused by the credential gate");
});