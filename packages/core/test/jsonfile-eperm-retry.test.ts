// REV-C-001-06: targeted verification of the bounded-retry EPERM fix in
// packages/core/src/jsonfile.ts. Proves that transient Windows EPERM failures
// on the final rename are retried a bounded number of times, that the write
// eventually succeeds once the transient error clears, and that atomic-write
// semantics hold (the target file is never left partial/corrupt).
//
// EPERM simulation seam: jsonfile.ts calls `renameSync` imported from
// "node:fs". Node snapshots builtin named exports when the builtin's ESM
// wrapper is first instantiated, so this test:
//   1. obtains the fs CJS exports object via createRequire (no ESM import of
//      node:fs before the patch),
//   2. monkey-patches `renameSync` on that object with a dispatcher driven by
//      mutable test state,
//   3. dynamically imports jsonfile.ts only AFTER the patch, so the module
//      under test binds the patched rename,
//   4. restores the real renameSync afterwards.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const nodeRequire = createRequire(import.meta.url);
const fs = nodeRequire("node:fs") as typeof import("node:fs");
const realRenameSync = fs.renameSync;

const state = {
  // Number of upcoming rename calls that should fail with EPERM.
  epermRemaining: 0,
  // If true, every rename call fails with EPERM forever (exhaustion case).
  failAlways: false,
  // Total number of rename calls made through the patched seam.
  calls: 0,
};

function makeEperm(): NodeJS.ErrnoException {
  const err = new Error(
    "EPERM: operation not permitted, rename"
  ) as NodeJS.ErrnoException;
  err.code = "EPERM";
  return err;
}

function patchedRenameSync(from: string, to: string): void {
  state.calls++;
  if (state.failAlways || state.epermRemaining > 0) {
    if (state.epermRemaining > 0) state.epermRemaining--;
    throw makeEperm();
  }
  realRenameSync(from, to);
}

// Patch BEFORE any ESM import of node:fs / the module under test.
fs.renameSync = patchedRenameSync;

const { atomicWrite } = await import("../src/jsonfile.ts");

after(() => {
  fs.renameSync = realRenameSync;
});

function freshTargetDir(): { dir: string; target: string } {
  const dir = fs.mkdtempSync(join(tmpdir(), "eperm-retry-"));
  return { dir, target: join(dir, "store.json") };
}

function cleanup(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

function resetState(): void {
  state.epermRemaining = 0;
  state.failAlways = false;
  state.calls = 0;
}

test("baseline: atomicWrite succeeds with no EPERM and leaves no tmp file", () => {
  resetState();
  const { dir, target } = freshTargetDir();
  try {
    const payload = JSON.stringify({ hello: "world", n: 42 });
    atomicWrite(target, payload);
    assert.equal(fs.readFileSync(target, "utf8"), payload);
    assert.equal(fs.existsSync(target + ".tmp"), false, "tmp file must be consumed by rename");
    assert.equal(state.calls, 1, "rename should be attempted exactly once");
  } finally {
    cleanup(dir);
  }
});

test("transient EPERM during rename is retried and the write eventually succeeds", () => {
  resetState();
  const { dir, target } = freshTargetDir();
  try {
    // Fail the first 3 rename attempts with EPERM, succeed on the 4th.
    state.epermRemaining = 3;
    const payload = JSON.stringify({ after: "retry", list: [1, 2, 3] });
    atomicWrite(target, payload); // must not throw
    assert.equal(fs.readFileSync(target, "utf8"), payload);
    assert.equal(state.calls, 4, "3 failed attempts + 1 successful attempt");
    assert.equal(fs.existsSync(target + ".tmp"), false, "tmp file must be consumed by the successful rename");
  } finally {
    cleanup(dir);
  }
});

test("EPERM that never clears throws after a BOUNDED number of attempts", () => {
  resetState();
  const { dir, target } = freshTargetDir();
  try {
    state.failAlways = true;
    assert.throws(
      () => atomicWrite(target, JSON.stringify({ doomed: true })),
      (err: unknown) => (err as NodeJS.ErrnoException).code === "EPERM",
      "must surface the EPERM once retries are exhausted"
    );
    // jsonfile.ts uses RENAME_MAX_ATTEMPTS = 6: one initial attempt plus six
    // bounded retries. Asserting the exact count proves the retry is bounded.
    assert.equal(state.calls, 7, "initial attempt + RENAME_MAX_ATTEMPTS(6) bounded retries");
  } finally {
    cleanup(dir);
  }
});

test("atomicity: persistent EPERM never leaves a partial/corrupt target file", () => {
  resetState();
  const { dir, target } = freshTargetDir();
  try {
    // Pre-existing store with known-good content.
    const original = JSON.stringify({ version: 1, keep: "me" });
    fs.writeFileSync(target, original, "utf8");

    state.failAlways = true;
    assert.throws(() => atomicWrite(target, JSON.stringify({ corrupted: "new" })));

    // The rename never completed, so the target must still hold the exact
    // original bytes: no truncation, no partial write, no corruption.
    assert.equal(fs.readFileSync(target, "utf8"), original);
  } finally {
    cleanup(dir);
  }
});

test("atomicity: write after transient EPERM leaves fully valid JSON target", () => {
  resetState();
  const { dir, target } = freshTargetDir();
  try {
    const original = JSON.stringify({ version: 1 });
    fs.writeFileSync(target, original, "utf8");

    state.epermRemaining = 2; // transient, clears mid-retry
    const payload = JSON.stringify({ version: 2, items: ["a", "b"] });
    atomicWrite(target, payload);

    // Target must contain exactly the new payload (atomic swap), never a
    // mixture of old and new content.
    const finalText = fs.readFileSync(target, "utf8");
    assert.equal(finalText, payload);
    assert.deepEqual(JSON.parse(finalText), { version: 2, items: ["a", "b"] });
    assert.equal(fs.existsSync(target + ".tmp"), false);
  } finally {
    cleanup(dir);
  }
});