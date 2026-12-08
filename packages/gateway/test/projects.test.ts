import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectRuntime } from "../src/projects.ts";

test("projects: create, link, persist, reverse lookup, remove", () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-proj-"));
  try {
    const events: string[] = [];
    const rt = new ProjectRuntime({ storeDir: dir, broadcast: (t) => events.push(t), log: () => {} });
    const p = rt.create({ name: "Alpha project", notes: "first" });
    assert.ok(p.id && p.name === "Alpha project");
    rt.linkSession(p.id, "sess-1");
    rt.linkWatch(p.id, "watch-9");
    assert.deepEqual(rt.sessionsOf(p.id), ["sess-1"]);
    assert.equal(rt.projectOfSession("sess-1")?.name, "Alpha project");
    assert.equal(rt.projectOfSession("nope"), undefined);
    // second runtime reloads from disk
    const rt2 = new ProjectRuntime({ storeDir: dir, broadcast: () => {}, log: () => {} });
    const loaded = rt2.list();
    assert.equal(loaded.length, 1);
    assert.deepEqual(loaded[0].sessions, ["sess-1"]);
    assert.deepEqual(loaded[0].watches, ["watch-9"]);
    // unlink
    rt2.linkSession(p.id, "sess-1", false);
    assert.deepEqual(rt2.sessionsOf(p.id), []);
    // update notes
    const upd = rt2.update(p.id, { notes: "updated" });
    assert.equal(upd?.notes, "updated");
    // remove
    assert.equal(rt2.remove(p.id), true);
    assert.equal(rt2.list().length, 0);
    assert.ok(events.includes("projects.changed"));
    assert.throws(() => rt2.create({ name: "" }), /name required/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
