import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cli, fixture } from "../scripts/fixture.js";

function run(repo, ...args) {
  const result = spawnSync(process.execPath, [cli, "--quiet", "--json", ...args], {
    cwd: repo.cwd,
    encoding: "utf8",
    timeout: 45000,
  });
  assert.ifError(result.error);
  const report = JSON.parse(result.stdout);
  assert.equal(result.status, report.exitCode, result.stderr);
  return report;
}

test("Jest attributes regressions, existing failures and retry passes in one run", (t) => {
  const repo = fixture(`test('total', () => expect(4).toBe(4));
    test('tax', () => expect(1).toBe(2));`);
  t.after(repo.cleanup);
  repo.write("math.test.js", `const fs = require('node:fs');
    test('total', () => {
      expect(5).toBe(4);
    });
    test('tax', () => expect(1).toBe(2));
    test('cold', () => {
      const warm = fs.existsSync('flag');
      fs.writeFileSync('flag', '');
      expect(warm).toBe(true);
    });`);
  repo.write("control.test.js", `require('node:fs').appendFileSync('visits', 'x');
    test('control', () => {});`);
  const before = repo.git("worktree", "list", "--porcelain");
  const report = run(repo, "--base-retries=1", "--", "jest", "math", "control", "--runInBand");
  assert.equal(report.exitCode, 1, JSON.stringify(report.diagnostics));
  assert.equal(report.runner, "jest");
  assert.equal(report.summary.total, 4);
  const byName = Object.fromEntries(report.failures.map((item) => [item.name, item]));
  assert.equal(byName.total.verdict, "branch-only");
  assert.equal(byName.total.line, 2);
  assert.equal(byName.total.failureLine, 3);
  assert.equal(byName.tax.verdict, "also-on-base");
  assert.equal(byName.tax.runs.base.length, 2);
  assert.equal(byName.cold.verdict, "retry-passed");
  assert.equal(readFileSync(join(repo.cwd, "visits"), "utf8"), "x");
  assert.equal(repo.git("worktree", "list", "--porcelain"), before);
});

test("Jest verifies a new __tests__ case through npm test and preserves its scope", (t) => {
  const repo = fixture("test('old', () => {});");
  t.after(repo.cleanup);
  repo.write("package.json", JSON.stringify({ scripts: { test: "jest --runInBand" } }));
  repo.write("value.js", "module.exports = 1;");
  repo.git("add", "value.js", "package.json");
  repo.git("commit", "--no-gpg-sign", "-qm", "Old implementation");
  repo.write("value.js", "module.exports = 2;");
  mkdirSync(join(repo.cwd, "__tests__"));
  repo.write("__tests__/cart.js", `test('total', () => expect(require('../value')).toBe(2));
    test('other', () => { throw Error('excluded'); });`);
  const report = run(repo, "--verify-fix", "--base=HEAD", "--", "npm", "test", "--", "cart", "-t", "total");
  assert.equal(report.exitCode, 0, JSON.stringify(report));
  assert.equal(report.runner, "jest");
  assert.deepEqual(report.appliedTests, ["__tests__/cart.js"]);
  assert.equal(report.verification.length, 1);
  const [fixed] = report.verification;
  assert.equal(fixed.verdict, "verified-fix");
  assert.deepEqual(fixed.reproduce, [
    "npm", "test", "--", "--runTestsByPath", "./__tests__/cart.js", "--ci", "-t", "^total$",
  ]);
});

test("Jest does not verify a runtime error and isolates a suite that cannot load", (t) => {
  const repo = fixture("test('old', () => {});");
  t.after(repo.cleanup);
  repo.write("math.test.js", `test('missing API', () => expect(require('./new-api')()).toBe(1));`);
  repo.write("load.test.js", `const api = require('./new-api'); test('load', () => api());`);
  repo.write("new-api.js", "module.exports = () => 1;");
  const report = run(repo, "--runner=jest", "--verify-fix", "--", "jest", "--runInBand");
  assert.equal(report.exitCode, 2);
  const reasons = Object.fromEntries(report.verification.map((item) => [item.name, item.reasonCode]));
  assert.equal(reasons["missing API"], "base-unavailable");
  assert.equal(reasons.load, "suite-error");
  assert.equal(report.diagnostics[0].stage, "baseline");
});

test("Jest reproduction targets a literal file and nested test name without writing snapshots", (t) => {
  const repo = fixture("test('snapshot', () => expect('fresh').toMatchSnapshot());");
  t.after(repo.cleanup);
  const file = "cart [total].test.js";
  repo.write(file, `describe('cart (US)', () => {
    test('cost + tax?', () => expect(2).toBe(3));
    test('cost + tax? extra', () => { throw Error('unrelated'); });
  });`);
  const report = run(repo, "--apply-tests-to-base", "--", "jest", "--runInBand",
    "--runTestsByPath", "math.test.js", file);
  assert.equal(existsSync(join(repo.cwd, "__snapshots__")), false);
  const failure = report.failures.find((item) => item.name === "cart (US) cost + tax?");
  assert.equal(failure.verdict, "also-on-base");
  const [program, ...args] = failure.reproduce;
  const rerun = spawnSync(program, [...args, "--json"], { cwd: repo.cwd, encoding: "utf8", timeout: 20000 });
  assert.equal(rerun.status, 1, rerun.stderr);
  const { testResults } = JSON.parse(rerun.stdout);
  assert.equal(testResults.length, 1);
  const executed = testResults[0].assertionResults.filter((a) => a.status === "failed");
  assert.deepEqual(executed.map((a) => a.fullName), [failure.name]);
});

test("Jest internal retries cannot turn an intermittent pass into a verified fix", (t) => {
  const repo = fixture("jest.retryTimes(1); let i = 0; test('flaky', () => expect(++i).toBe(2));");
  t.after(repo.cleanup);
  const report = run(repo, "--runner=jest", "--verify-fix");
  assert.equal(report.exitCode, 2);
  assert.equal(report.verification[0].reasonCode, "runner-retry");
  assert.equal(report.base, null);
});

test("Jest reports missing installations and rejects mismatched or conflicting options", (t) => {
  const repo = fixture("test('works', () => {});");
  t.after(repo.cleanup);
  unlinkSync(join(repo.cwd, "node_modules"));
  const missing = run(repo, "--runner", "jest");
  assert.equal(missing.exitCode, 2);
  assert.equal(missing.diagnostics[0].code, "missing-jest");
  for (const args of [
    ["--runner=other"], ["--runner=jest", "--", "vitest"], ["--", "jest", "--watchAll"],
    ["--", "jest", "--output-file=other"], ["--", "jest", "-u"], ["--", "jest", "--updateSnapshot"],
  ]) {
    const report = run(repo, ...args);
    assert.equal(report.exitCode, 2);
    assert.equal(report.diagnostics[0].code, "usage");
  }
});
