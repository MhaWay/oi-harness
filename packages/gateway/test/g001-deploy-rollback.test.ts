import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DEPLOY = join(ROOT, "scripts/deploy.sh");
const DRILL = join(ROOT, "scripts/g001-deploy-drill.sh");

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), "g001-deploy-rollback-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function env(root, extra = {}) {
  return {
    ...process.env,
    OH_SIMULATE: "1",
    OH_INSTALL_ROOT: join(root, "install"),
    OH_DATA_HOME: join(root, "data-home"),
    OH_DATA_DIR: join(root, "data-home", ".o-harness"),
    ...extra,
  };
}
function run(script, args, environment) {
  return spawnSync("bash", [script, ...args], { cwd: ROOT, env: environment, encoding: "utf8" });
}
function output(result) { return String(result.stdout || "") + String(result.stderr || ""); }
function releases(root) {
  const dir = join(root, "install", "releases");
  return existsSync(dir) ? readdirSync(dir).filter((n) => !n.startsWith(".")) : [];
}

describe("G-R07-C deployment rollback", () => {
  it("dry-run has zero mutations and real apply is guarded", (t) => {
    const root = temp(t);
    const dry = run(DEPLOY, ["--dry-run"], env(root));
    assert.equal(dry.status, 0, output(dry));
    assert.match(output(dry), /DRY-RUN no mutations/);
    assert.equal(existsSync(join(root, "install")), false);
    assert.equal(existsSync(join(root, "data-home")), false);

    const realEnv = env(root);
    delete realEnv.OH_SIMULATE;
    delete realEnv.OH_ALLOW_REAL_DEPLOY;
    const real = run(DEPLOY, ["--apply"], realEnv);
    assert.equal(real.status, 2, output(real));
    assert.match(output(real), /REFUSED/);
    assert.equal(existsSync(join(root, "install")), false);
  });

  it("health failure rolls back to the preserved release and retains both releases", (t) => {
    const root = temp(t);
    const environment = env(root);
    const first = run(DEPLOY, ["--apply"], environment);
    assert.equal(first.status, 0, output(first));
    const current = join(root, "install", "current");
    const previous = join(root, "install", "previous");
    const firstRelease = readlinkSync(current);
    assert.ok(firstRelease.length > 0);

    const second = run(DEPLOY, ["--apply"], { ...environment, OH_SIMULATE_HEALTH_FAIL: "1" });
    assert.equal(second.status, 1, output(second));
    assert.match(output(second), /DEPLOY-ROLLED-BACK/);
    assert.equal(readlinkSync(current), firstRelease);
    assert.equal(readlinkSync(previous), firstRelease);
    assert.equal(releases(root).length, 2);
    assert.match(readFileSync(join(root, "data-home", ".o-harness", "service.state"), "utf8"), /state=running/);
  });

  it("supports explicit rollback with separate installation and persistent data", (t) => {
    const root = temp(t);
    const environment = env(root);
    assert.equal(run(DEPLOY, ["--apply"], environment).status, 0);
    const current = join(root, "install", "current");
    const firstRelease = readlinkSync(current);
    assert.equal(run(DEPLOY, ["--apply"], environment).status, 0);
    assert.notEqual(readlinkSync(current), firstRelease);
    const rolledBack = run(DEPLOY, ["--rollback"], environment);
    assert.equal(rolledBack.status, 0, output(rolledBack));
    assert.match(output(rolledBack), /ROLLBACK-OK/);
    assert.equal(readlinkSync(current), firstRelease);
    assert.ok(existsSync(join(root, "data-home", ".o-harness", "service.state")));
    assert.ok(!firstRelease.startsWith(join(root, "data-home")));
  });



  it("start failure uses the common rollback and pending recovery is verified", (t) => {
    const root = temp(t);
    const environment = env(root);
    assert.equal(run(DEPLOY, ["--apply"], environment).status, 0);
    const current = join(root, "install", "current");
    const first = readlinkSync(current);
    assert.equal(run(DEPLOY, ["--apply"], environment).status, 0);
    const second = readlinkSync(current);
    assert.notEqual(first, second);

    const failed = run(DEPLOY, ["--apply"], { ...environment, OH_SIMULATE_START_FAIL: "1" });
    assert.equal(failed.status, 1, output(failed));
    assert.match(output(failed), /DEPLOY-ROLLED-BACK/);
    assert.equal(readlinkSync(current), second);

    // Recreate an interrupted activation marker: the next apply must recover
    // the preserved release before staging a new one.
    const pending = join(root, "data-home", ".o-harness", "deploy-pending");
    writeFileSync(pending, `release=${second}\nprevious=${first}\n`);
    const recovered = run(DEPLOY, ["--apply"], environment);
    assert.equal(recovered.status, 0, output(recovered));
    assert.match(output(recovered), /RECOVERY-OK previous=/);
    assert.equal(existsSync(pending), false);
    assert.notEqual(readlinkSync(current), second);
  });



  it("first install failure without a previous release is contained", (t) => {
    const root = temp(t);
    const result = run(DEPLOY, ["--apply"], { ...env(root), OH_SIMULATE_START_FAIL: "1" });
    assert.equal(result.status, 1, output(result));
    assert.equal(existsSync(join(root, "install", "current")), false);
    assert.equal(releases(root).length, 1, "failed release is retained for diagnosis");
    assert.equal(existsSync(join(root, "data-home", ".o-harness", "deploy-pending")), false);
  });

  it("runs the isolated drill without Docker or a real deployment", (t) => {
    const root = temp(t);
    const result = run(DRILL, [], env(root));
    assert.equal(result.status, 0, output(result));
    assert.match(output(result), /G001-DEPLOY-DRILL-OK/);
  });
});
