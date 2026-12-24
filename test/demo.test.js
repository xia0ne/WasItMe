import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cli } from "../scripts/fixture.js";

function sandbox(t) {
  const cwd = mkdtempSync(join(tmpdir(), "wasitme demo "));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return cwd;
}

function run(cwd, args, status = 0, env = {}) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd, encoding: "utf8", env: { ...process.env, TMPDIR: cwd, ...env }, timeout: 30000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, status, result.stderr + result.stdout);
  return result;
}

test("help aliases work without a project or Git", t => {
  const cwd = sandbox(t);
  const help = (...args) => run(cwd, args, 0, { PATH: cwd }).stdout;
  assert.equal(help("help"), help("--help"));
  assert.equal(help("help"), help("-h"));
  assert.match(help("help"), /wasitme demo/);
  assert.equal(help("help", "demo"), help("demo", "--help"));
  assert.match(help("demo", "-h"), /--verify-fix/);
  assert.match(run(cwd, ["help", "unknown"], 2).stderr, /Usage/);
  assert.deepEqual(readdirSync(cwd), []);
});

test("demo runs four cases in isolation and cleans up even when Git is missing", t => {
  const cwd = sandbox(t);
  const { stdout } = run(cwd, ["demo"]);
  assert.match(stdout, /4 failed \/ 4 tests/);
  assert.match(stdout, /cart total.*math.test.js:5/);
  assert.match(stdout, /npx wasitme demo --bisect/);
  assert.match(stdout, /npx wasitme demo --verify-fix/);
  assert.deepEqual(readdirSync(cwd), []);
  const failed = run(cwd, ["demo", "--agent"], 2, { PATH: cwd });
  assert.match(JSON.parse(failed.stdout).diagnostics[0].message, /git/i);
  assert.deepEqual(readdirSync(cwd), []);
});

test("demo ignores caller configuration and Git overrides, and keeps requested reports", t => {
  const cwd = sandbox(t);
  const overrides = mkdtempSync(join(tmpdir(), "wasitme git overrides "));
  t.after(() => rmSync(overrides, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd });
  writeFileSync(join(cwd, "wasitme.config.json"), "invalid");
  const env = { GIT_INDEX_FILE: join(overrides, "caller-index"), GIT_WORK_TREE: cwd, GIT_DIR: join(overrides, "unused") };
  const result = run(cwd, ["demo", "--agent", "--save-json", "full.json", "--html", "cart.html"], 0, env);
  assert.equal(result.stderr, "");
  assert.equal(JSON.parse(result.stdout).exitCode, 2);
  const full = JSON.parse(readFileSync(join(cwd, "full.json")));
  assert.equal(full.exitCode, 2);
  assert.deepEqual(full.failures.map(test => test.verdict), ["branch-only", "also-on-base", "retry-passed", "unknown"]);
  assert.deepEqual(full.failures[0].reproduce, ["npx", "wasitme", "demo"]);
  assert.equal(full.failures[0].runs.base[0].status, "passed");
  assert.equal(full.failures[3].reasonCode, "base-missing");
  assert.match(readFileSync(join(cwd, "cart.html"), "utf8"), /cart total/);
  const duplicate = run(cwd, ["demo", "--json", "--save-json", "full.json"], 2);
  assert.equal(JSON.parse(duplicate.stdout).diagnostics[0].code, "json-write");
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, "full.json"))), full);
  assert.deepEqual(readdirSync(cwd).sort(), [".git", "cart.html", "full.json", "wasitme.config.json"]);
});

test("demo bisects the history, verifies the fix and overlays the new discount test", t => {
  const cwd = sandbox(t);
  const report = flag => JSON.parse(run(cwd, ["demo", flag, "--quiet", "--json"]).stdout);
  const traced = report("--bisect");
  assert.equal(traced.bisect.commitCount, 8);
  assert.equal(traced.bisect.checkedCommits, 4);
  assert.match(traced.failures[0].bisect.firstBad.subject, /Add price and quantity/);
  assert.equal(traced.exitCode, 1);
  const fixed = report("--verify-fix");
  assert.equal(fixed.exitCode, 0);
  assert.deepEqual(fixed.verification.map(test => test.verdict), ["not-reproduced", "verified-fix"]);
  assert.equal(report("--apply-tests-to-base").summary.alsoOnBase, 2);
  assert.deepEqual(readdirSync(cwd), []);
});

test("demo rejects project options and forwarded test commands before setup", t => {
  const cwd = sandbox(t);
  for (const args of [["--runner=jest"], ["--record"], ["--github"], ["--", "npm", "test"]]) {
    const result = run(cwd, ["demo", "--agent", ...args], 2);
    assert.equal(JSON.parse(result.stdout).diagnostics[0].code, "usage");
  }
  assert.deepEqual(readdirSync(cwd), []);
});
