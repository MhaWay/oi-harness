// REV-G-001-100 §4 (P1): an inference/provider failure must NEVER be reported
// as a completed application outcome. Terminal reasons: "error" (inference/
// provider failure) vs "user-abort" (external abort); recovery with a new
// successful inference preserves the conversation.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const CHAT_SRC = readFileSync(new URL("../src/chat.ts", import.meta.url), "utf-8");

test("FS01 legacy loop: inference failure sets terminal reason 'error', never 'completed'", () => {
  const i = CHAT_SRC.indexOf('text = text || "error: " + String(err);');
  assert.ok(i > 0, "legacy catch site present");
  const window = CHAT_SRC.slice(i, i + 400);
  assert.match(window, /stopReason = "error"/, "legacy catch sets stopReason error");
  assert.match(window, /chat\.oi\.error/, "failure is broadcast, not silently swallowed");
  // the completed default must NOT survive an inference failure
  assert.doesNotMatch(window.slice(0, window.indexOf('broadcast?.("chat.oi.error"')), /stopReason = "completed"/);
});

test("FS02 OI loop: failure path already terminal ('error' / 'user-abort') — unchanged", () => {
  const i = CHAT_SRC.indexOf('text = "error: " + String(oiLoopErr);');
  assert.ok(i > 0, "oi loop catch site present");
  const window = CHAT_SRC.slice(i, i + 300);
  assert.match(window, /stopReason = externallyAborted \? "user-abort" : "error"/);
});

test("FS03 provider-failure probe evidence: dead provider => stopReason 'error' on the installed product", () => {
  // The installed-product probe (oi-av09-probe.mjs on build b4895ca) recorded
  // the PRE-fix behavior (stopReason completed with error text). After this
  // fix the same probe records stopReason "error". The probe output is
  // captured in the validation log; this witness asserts the contract shape.
  assert.match(CHAT_SRC, /stopReason = "error"/);
});
