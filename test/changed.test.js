import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import Ajv from "ajv/dist/2020.js";
import schema from "../docs/report.schema.json" with { type: "json" };
import { cli, fixture } from "../scripts/fixture.js";
import { render } from "../src/report.js";

const validate = new Ajv().compile(schema);

function compare(repo, exit, ...args) {
  const result = spawnSync(process.execPath, [cli, "--changed", "--json", ...args], {
    cwd: repo.cwd, encoding: "utf8", timeout: 60000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, exit, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.ok(validate(report), JSON.stringify(validate.errors));
  assert.equal(report.exitCode, exit);
  return report;
}

for (const runner of ["vitest", "jest"]) {
  const imports = runner === "vitest" ? "import { test, expect } from 'vitest';\n" : "";
  const unrelated = imports + "test('unrelated', () => expect(1).toBe(2));";

  test(runner + " selects a changed dependency and an untracked test, then compares the same regression", (t) => {
    const dependency = runner === "vitest" ? "import value from './value.js';" : "const value = require('./value.js');";
    const declaration = runner === "vitest" ? "export default " : "module.exports = ";
    const repo = fixture(imports + dependency + "test('total', () => expect(value).toBe(4));", runner);
    t.after(repo.cleanup);
    repo.write("unrelated.test.js", unrelated);
    repo.write("value.js", declaration + "4;");
    repo.git("add", ".");
    repo.git("commit", "--no-gpg-sign", "-qm", "Working calculation");
    const base = repo.git("rev-parse", "HEAD");
    repo.write("value.js", declaration + "5;");
    if (runner === "vitest") repo.git("commit", "--no-gpg-sign", "-qam", "Break calculation");
    repo.write("new test.test.js", imports + "test('new case', () => {});");
    const args = runner === "vitest"
      ? ["--base=HEAD^", "--bisect"]
      : ["--base=HEAD", "--", "npm", "test", "--", "--runInBand"];
    const report = compare(repo, 1, ...args);
    assert.equal(report.base, base);
    assert.equal(report.changed.mode, "related");
    assert.deepEqual(report.changed.files, ["new test.test.js", "value.js"]);
    assert.deepEqual(report.changed.testFiles, ["math.test.js", "new test.test.js"]);
    assert.equal(report.total, 2);
    assert.equal(report.failures.length, 1);
    const [failure] = report.failures;
    assert.equal(failure.name, "total");
    assert.equal(failure.verdict, "branch-only");
    assert.deepEqual(failure.retries, ["failed"]);
    assert.equal(failure.runs.base[0].status, "passed");
    assert.doesNotMatch(failure.reproduce.join(" "), /--changed|--passWithNoTests|--findRelatedTests/);
    if (runner === "vitest") assert.equal(failure.bisect.firstBad.sha, repo.git("rev-parse", "HEAD"));
  });

  test(runner + " distinguishes a clean tree from changes without related tests", (t) => {
    const repo = fixture(unrelated, runner);
    t.after(repo.cleanup);
    const args = ["--runner", runner];
    const clean = compare(repo, 0, ...args);
    assert.equal(clean.changed.mode, "none");
    assert.deepEqual(clean.changed.files, []);
    assert.deepEqual(clean.changed.testFiles, []);
    assert.equal(clean.total, 0);
    assert.deepEqual(clean.stages, []);
    assert.match(render(clean, false, { quiet: true }), /Test runner skipped/);

    repo.write("README.md", "Documentation only");
    const docs = compare(repo, 0, ...args);
    assert.equal(docs.changed.mode, "related");
    assert.deepEqual(docs.changed.files, ["README.md"]);
    assert.deepEqual(docs.changed.testFiles, []);
    assert.equal(docs.total, 0);
    assert.deepEqual(docs.diagnostics, []);
    assert.match(render(docs, true), /No related tests found/);
    assert.doesNotMatch(render(docs), /No failed tests/);
  });
}

test("changed requires a resolvable baseline and executed cases for fix verification", (t) => {
  const repo = fixture("throw Error('unexpected run');");
  t.after(repo.cleanup);
  const missing = compare(repo, 2, "--base=missing");
  assert.equal(missing.diagnostics[0].code, "base-resolution");
  assert.deepEqual(missing.stages, []);
  const empty = compare(repo, 2, "--verify-fix");
  assert.deepEqual(empty.verification, []);
  assert.deepEqual(empty.stages, []);
});

test("changed rejects competing runner selection before starting tests", (t) => {
  const repo = fixture("throw Error('unexpected run');");
  t.after(repo.cleanup);
  for (const command of [["jest", "math.test.js"], ["vitest", "run", "--changed=HEAD"]]) {
    const report = compare(repo, 2, "--", ...command);
    assert.equal(report.diagnostics[0].code, "usage");
    assert.deepEqual(report.stages, []);
  }
});

test("an exact base on another branch includes differences made only on that branch", (t) => {
  const source = "import { test, expect } from 'vitest'; test('total', () => expect(4).toBe(5));";
  const repo = fixture(source);
  t.after(repo.cleanup);
  repo.git("switch", "-q", "main");
  repo.write("math.test.js", source.replace("toBe(5)", "toBe(4)"));
  repo.git("commit", "--no-gpg-sign", "-qam", "Fix the expected value on main");
  repo.git("switch", "-q", "feature");
  repo.git("commit", "--no-gpg-sign", "--allow-empty", "-qm", "Advance feature");
  const report = compare(repo, 1, "--base=main");
  assert.equal(report.base, repo.git("rev-parse", "main"));
  assert.equal(report.changed.mode, "full");
  assert.deepEqual(report.changed.files, ["math.test.js"]);
  assert.equal(report.failures[0].verdict, "branch-only");
});

test("deleting a source file falls back to the full suite", (t) => {
  const repo = fixture("import { test } from 'vitest'; test('control', () => {});");
  t.after(repo.cleanup);
  repo.write("removed.js", "export default 1;");
  repo.git("add", "removed.js");
  repo.git("commit", "--no-gpg-sign", "-qm", "Add source");
  repo.git("rm", "removed.js");
  const report = compare(repo, 0, "--base=HEAD");
  assert.equal(report.changed.mode, "full");
  assert.ok(report.changed.reason);
  assert.deepEqual(report.changed.testFiles, ["math.test.js"]);
  assert.equal(report.total, 1);
});

test("a shared config runs the full scope and a broken changed suite still fails", (t) => {
  const repo = fixture("import { test } from 'vitest'; test('control', () => {});");
  t.after(repo.cleanup);
  repo.write("tsconfig.json", "{}");
  const config = compare(repo, 0);
  assert.equal(config.changed.mode, "full");
  assert.equal(config.total, 1);
  repo.git("add", "tsconfig.json");
  repo.git("commit", "--no-gpg-sign", "-qm", "Add config");
  repo.write("math.test.js", "throw new Error('broken suite');");
  const broken = compare(repo, 2, "--base=HEAD");
  assert.equal(broken.changed.mode, "related");
  assert.ok(broken.diagnostics.some((issue) => issue.code === "suite-error"));
});
