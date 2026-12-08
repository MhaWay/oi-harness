import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionsStore } from "@o-harness/core";

test("dot session kind round-trips and archives", () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-dotkind-"));
  const sessions = new SessionsStore(dir);
  try {
    sessions.create("Ordis", "main", "core");
    const ns = sessions.create("job1", undefined, "dot");
    const dots = sessions.list({}).filter((x) => x.kind === "dot");
    assert.equal(dots.length, 1);
    assert.equal(dots[0].id, ns.id);
    assert.equal(sessions.get(ns.id)?.kind, "dot");
    assert.equal(sessions.get("main")?.kind, "core");
    assert.equal(sessions.archive(ns.id, true), true);
    assert.equal(sessions.list({}).filter((x) => x.kind === "dot").length, 0);
    assert.equal(sessions.list({ includeArchived: true }).filter((x) => x.kind === "dot").length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
