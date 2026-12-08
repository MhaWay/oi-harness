import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnectionsRuntime } from "../src/connections.ts";

test("connections: upsert/list masks secrets/remove + persist", () => {
  const dir = mkdtempSync(join(tmpdir(), "oh-conn-"));
  try {
    const rt = new ConnectionsRuntime({ storeDir: dir, broadcast: () => {} });
    rt.load();
    const c1 = rt.upsert({ kind: "github", name: "Main GitHub", status: "configured", details: "repo access for O-Harness", config: { token: "ghp_secrettoken123456", owner: "MhaWay" }, createdBy: "model" });
    assert.ok(c1 && c1.id);
    assert.equal(c1.kind, "github");
    assert.equal(c1.status, "configured");
    const list = rt.list(true);
    assert.equal(list.length, 1);
    const masked = list[0].config.token;
    assert.ok(!masked.includes("ghp_secrettoken123456"), "secret must be masked, got " + masked);
    assert.ok(masked.startsWith("ghp_"), "masked keeps first 4");
    // update by id
    const c2 = rt.upsert({ id: c1.id, kind: "github", name: "Main GitHub", status: "error", details: "token expired", config: { owner: "MhaWay" } });
    assert.ok(c2 && c2.id === c1.id);
    assert.equal(rt.list(true).length, 1);
    assert.equal(rt.list()[0].status, "error");
    // reload persistence
    const rt2 = new ConnectionsRuntime({ storeDir: dir, broadcast: () => {} });
    rt2.load();
    assert.equal(rt2.list(true).length, 1);
    assert.equal(rt2.list(true)[0].name, "Main GitHub");
    // remove
    assert.equal(rt2.remove(c1.id), true);
    assert.equal(rt2.list(true).length, 0);
    assert.equal(rt2.remove("nope"), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
