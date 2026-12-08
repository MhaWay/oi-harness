import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkillsRuntime } from "../src/skills.ts";

test("skills: write, list, read, description extraction, safety", () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-skills-"));
  try {
    const sk = new SkillsRuntime(dir);
    assert.deepEqual(sk.list(), []);
    const w = sk.write("deploy", "desc: Deploy the harness safely\n\n## Steps\n1. build\n2. test");
    assert.equal(w.ok, true);
    assert.equal(w.name, "deploy");
    const list = sk.list();
    assert.equal(list.length, 1);
    assert.equal(list[0].name, "deploy");
    assert.match(list[0].description, /Deploy the harness safely/);
    const txt = sk.read("deploy");
    assert.match(txt ?? "", /build/);
    // path traversal collapses to a harmless basename
    const evil = sk.write("../evil", "x");
    assert.equal(evil.name, "evil");
    assert.ok(sk.list().every((s) => !s.name.includes("..")));
    // remove
    assert.equal(sk.remove("deploy"), true);
    assert.equal(sk.list().length, 1); // evil remains
    assert.equal(sk.read("deploy"), null);
    sk.remove("evil");
    assert.equal(sk.list().length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("skills: missing description falls back to first body line", () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-skills2-"));
  try {
    const sk = new SkillsRuntime(dir);
    sk.write("fallback", "# Title\n\nSome body line that describes it.");
    const list = sk.list();
    assert.equal(list.length, 1);
    assert.match(list[0].description, /Some body line/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
