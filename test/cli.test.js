import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import Ajv from "ajv/dist/2020.js";
import schema from "../docs/report.schema.json" with { type: "json" };
import { cli, fixture } from "../scripts/fixture.js";

const validate = new Ajv().compile(schema);
const green = "import { test, expect } from 'vitest'; test('total', () => expect(4).toBe(4));";
function run(repo, ...args) {
  const result = spawnSync(process.execPath, [cli, "--json", ...args], {
    cwd: repo.cwd,
    encoding: "utf8",
    timeout: 45000,
  });
  assert.ifError(result.error);
  const report = JSON.parse(result.stdout);
  assert.ok(validate(report), JSON.stringify(validate.errors));
  assert.equal(report.exitCode, result.status);
  const summary = report.summary;
  assert.equal(summary.total, report.total);
  assert.equal(summary.failed, report.totalFailures ?? report.failures.length);
  assert.equal(summary.failed, summary.branchOnly + summary.alsoOnBase + summary.retryPassed + summary.inconclusive);
  return result;
}

test("a green npm test run does not need a valid base", (t) => {
  const repo = fixture(green);
  t.after(repo.cleanup);
  const result = run(repo, "--base", "missing", "--", "npm", "test");
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.total, 1);
  assert.equal(report.schemaVersion, 1);
  assert.deepEqual(report.summary, {
    total: 1, failed: 0, branchOnly: 0, alsoOnBase: 0, retryPassed: 0, inconclusive: 0,
  });
  assert.deepEqual(report.diagnostics, []);
  assert.deepEqual(report.failOn, ["any"]);
  assert.equal(report.exitCode, 0);
  assert.deepEqual(report.failures, []);
  assert.equal(report.diagnosis, undefined);
});

test("retry worker limits shrink as files pass and leave initial commands and reruns alone", (t) => {
  const repo = fixture(green);
  t.after(repo.cleanup);
  repo.write("math.test.js", green.replace("expect(4)", "expect(5)"));
  repo.write("cold.test.js", `import { test } from 'vitest';
    import { existsSync, writeFileSync } from 'node:fs';
    test('cold', () => {
      if (existsSync('ready')) return;
      writeFileSync('ready', 'yes');
      throw Error('retry');
    });`);
  repo.write("wasitme.config.json", JSON.stringify({ retryWorkers: 1, retries: 2 }));
  const result = run(repo, "--retry-workers=3", "--", "npm", "test");
  assert.equal(result.status, 1, result.stdout);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.stages.map(s => s.workers), [undefined, 2, 1, 1]);
  assert.equal(report.summary.retryPassed, 1);
  assert.equal(report.summary.branchOnly, 1);
  for (const failure of report.failures) assert.doesNotMatch(failure.reproduce.join(" "), /maxWorkers/);
});

test("invalid retry limits and conflicting runner flags fail before launching tests", (t) => {
  const repo = fixture(green);
  t.after(repo.cleanup);
  repo.write("package.json", JSON.stringify({ scripts: { test: "jest --runInBand" } }));
  for (const args of [["0"], ["2.5"], ["auto", "--", "npm", "test"],
    ["3", "--", "playwright", "test", "-j2"], ["1", "--", "vitest", "run", "--maxWorkers=2"]]) {
    const report = JSON.parse(run(repo, "--retry-workers", ...args).stdout);
    assert.equal(report.diagnostics[0].code, "usage");
    assert.deepEqual(report.stages, []);
  }
});

function repaired(t) {
  const repo = fixture(green);
  t.after(repo.cleanup);
  repo.write("value.js", "export default 4;");
  repo.git("add", "value.js");
  repo.git("commit", "--no-gpg-sign", "-qm", "Value source");
  repo.write("value.js", "export default 5;");
  repo.write("new.test.js", "import { test, expect } from 'vitest';\nimport value from './value.js';\n" +
    "test('fixed value', () => expect(value).toBe(5));");
  return repo;
}

test("project defaults respect explicit test commands, flags and verification policy", (t) => {
  const repo = repaired(t);
  repo.write("wasitme.config.json", JSON.stringify({
    base: "HEAD", runner: "jest", retries: 2, baseRetries: 1, timeout: 15, failOn: "branch-only",
  }));
  const result = run(repo, "--verify-fix", "--", "vitest", "run", "new.test.js");
  assert.equal(result.status, 0, result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.baseRef, "HEAD");
  assert.equal(report.runner, "vitest");
  assert.equal(report.verification[0].runs.current.length, 3);
  assert.equal(report.verification[0].runs.base.length, 2);
  assert.deepEqual(report.failOn, ["any"]);
  repo.write("math.test.js", green.replace("expect(4)", "expect(5)"));
  const override = run(repo, "--runner=vitest", "--base=main", "--retries=1", "--fail-on=also-on-base");
  assert.equal(override.status, 0, override.stdout);
  const changed = JSON.parse(override.stdout);
  assert.deepEqual(changed.failOn, ["also-on-base"]);
  assert.equal(changed.baseRef, "main");
  assert.equal(changed.failures[0].retries.length, 1);
});

test("malformed and unsupported configuration fails before tests and --no-config bypasses it", (t) => {
  const repo = fixture(green);
  t.after(repo.cleanup);
  for (const invalid of ["{", "null", '{"timeout":"1"}', '{"retry":1}', '{"retries":0}']) {
    repo.write("wasitme.config.json", invalid);
    const result = run(repo);
    assert.equal(result.status, 2);
    const report = JSON.parse(result.stdout);
    assert.deepEqual(report.stages, []);
    assert.equal(report.diagnostics[0].code, "usage");
  }
  assert.equal(run(repo, "--no-config").status, 0);
});

test("--verify-fix applies a new passing test to old code and checks both retry counts", (t) => {
  const repo = repaired(t);
  const before = repo.git("worktree", "list", "--porcelain");
  const result = run(repo, "--verify-fix", "--base", "HEAD", "--retries=2", "--base-retries=1", "--report=fix.md");
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.failures.length, 0);
  assert.equal(report.verification.length, 2);
  const fixed = report.verification.find((test) => test.name === "fixed value");
  assert.equal(fixed.verdict, "verified-fix");
  assert.equal(fixed.fileChange, "added");
  assert.ok(fixed.reproduce.includes("./new.test.js:3"));
  assert.deepEqual(fixed.runs.current.map((r) => r.status), ["passed", "passed", "passed"]);
  assert.deepEqual(fixed.runs.base.map((r) => r.status), ["failed", "failed"]);
  assert.equal(report.verification.find((test) => test.name === "total").verdict, "not-reproduced");
  assert.deepEqual(report.appliedTests.sort(), ["math.test.js", "new.test.js"]);
  const markdown = readFileSync(join(repo.cwd, "fix.md"), "utf8");
  assert.match(markdown, /Verified fix \(1\)/);
  assert.doesNotMatch(markdown, /No comparison needed|AssertionError/);
  assert.equal(repo.git("worktree", "list", "--porcelain"), before);
});

test("verification keeps current failures in the v1 summary even alongside verified fixes", (t) => {
  const repo = repaired(t);
  repo.write("math.test.js", "import value from './value.js'; " + green +
    "test('introduced', () => expect(value).toBe(4));" +
    "test('still broken', () => expect(1).toBe(0));");
  const result = run(repo, "--verify-fix", "--base=HEAD");
  assert.equal(result.status, 1, result.stdout);
  const { summary, verification } = JSON.parse(result.stdout);
  assert.equal(summary.failed, 2);
  assert.equal(summary.branchOnly, 1);
  assert.equal(summary.alsoOnBase, 1);
  assert.deepEqual(verification.map((item) => item.verdict).sort(), [
    "introduced-failure", "not-reproduced", "still-failing", "verified-fix",
  ]);
});

test("verification respects name filters, distinguishes a double pass and rejects empty scope", (t) => {
  const repo = fixture(green + "test('unrelated', () => expect(0).toBe(1));");
  t.after(repo.cleanup);
  const args = ["--verify-fix", "--", "vitest", "run", "-t"];
  const result = run(repo, ...args, "total");
  assert.equal(result.status, 1, result.stdout);
  assert.deepEqual(JSON.parse(result.stdout).verification.map((t) => t.verdict), ["not-reproduced"]);
  const skipped = run(repo, ...args, "missing");
  assert.equal(skipped.status, 2, skipped.stdout);
  assert.equal(JSON.parse(skipped.stdout).diagnostics[0].code, "no-tests");
});

test("missing APIs and fixtures on the base cannot verify a fix", (t) => {
  const repo = repaired(t);
  repo.write("api.js", "export function added() { return 1; }");
  repo.write("fixture.test.js", "import './api.js'; " + green);
  repo.write("math.test.js", "import {test, expect} from 'vitest'; import value from './value.js';" +
    "test('api', () => expect(value === 5 ? 1 : value.unknown()).toBe(1));");
  const before = repo.git("worktree", "list", "--porcelain");
  const result = run(repo, "--verify-fix", "--base=HEAD");
  assert.equal(result.status, 2, result.stdout);
  const { verification, diagnostics } = JSON.parse(result.stdout);
  const byFile = Object.fromEntries(verification.map((test) => [test.file, test]));
  assert.equal(byFile["fixture.test.js"].reasonCode, "suite-error");
  assert.equal(byFile["math.test.js"].reasonCode, "base-unavailable");
  assert.equal(byFile["new.test.js"].verdict, "verified-fix");
  assert.equal(diagnostics[0].stage, "baseline");
  assert.equal(repo.git("worktree", "list", "--porcelain"), before);
});

test("verification rejects unstable current and baseline tests in either direction", (t) => {
  const repo = repaired(t);
  repo.write("math.test.js", "import value from './value.js'; import fs from 'node:fs'; " + green +
    "const first = !fs.existsSync('visit'); fs.writeFileSync('visit', '');" +
    "test('cold', () => expect(first).toBe(false));" +
    "test('warm', () => expect(first).toBe(true));" +
    "test('base', () => expect(value === 5 || !first).toBe(true));" +
    "test.skipIf(value === 4)('skip', () => {});");
  const result = run(repo, "--verify-fix", "--base=HEAD", "--base-retries=1");
  assert.equal(result.status, 2, result.stdout);
  const { verification, failures } = JSON.parse(result.stdout);
  const reasons = Object.fromEntries(verification.map((test) => [test.name, test.reasonCode]));
  assert.equal(reasons.cold, "retry-changed");
  assert.equal(reasons.warm, "retry-changed");
  assert.equal(reasons.base, "base-unstable");
  assert.equal(reasons.skip, "base-skipped");
  assert.equal(failures[0].verdict, "retry-passed");
});

test("verification rejects failure filters and records interrupted comparisons", (t) => {
  const repo = fixture(green);
  t.after(repo.cleanup);
  for (const flag of ["--only=unknown", "--fail-on=any"]) {
    const result = run(repo, "--verify-fix", flag);
    assert.equal(result.status, 2);
    assert.deepEqual(JSON.parse(result.stdout).stages, []);
  }
  const missing = run(repo, "--verify-fix", "--base=missing");
  assert.equal(missing.status, 2);
  assert.equal(JSON.parse(missing.stdout).verification[0].reasonCode, "comparison-error");
});

test("checks the same failing tests without disturbing uncommitted edits or leaving a checkout", (t) => {
  const repo = fixture(green);
  t.after(repo.cleanup);
  repo.write("math.test.js", green.replace("expect(4)", "expect(5)"));
  const edits = repo.git("diff");
  const before = repo.git("worktree", "list", "--porcelain");
  const result = run(repo);
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.base, repo.git("rev-parse", "main"));
  assert.equal(report.baseRef, "main");
  assert.equal(report.baseMode, "merge-base");
  assert.equal(report.failures[0].fileChange, "modified");
  assert.deepEqual(report.failures[0].changedLines, [1]);
  assert.equal(report.failures[0].verdict, "branch-only");
  assert.equal(report.failures[0].locationKind, "definition");
  assert.equal(report.failures[0].line, 1);
  assert.ok(report.failures[0].reproduce.includes("./math.test.js:1"));
  assert.ok(report.durationMs > 0);
  assert.equal(report.failures[0].runs.base.length, 1);
  assert.ok(Number.isFinite(report.failures[0].runs.current[0].durationMs));
  assert.equal(repo.git("diff"), edits);
  assert.equal(repo.git("worktree", "list", "--porcelain"), before);
});

test("reports matching failures, a retry pass and changed errors without overstating evidence", (t) => {
  const old = green + "\ntest('tax', () => expect(2).toBe(3));";
  const repo = fixture(old.replace("expect(4)", "expect(6)"));
  t.after(repo.cleanup);
  repo.write(
    "math.test.js",
    old.replace("expect(4)", "expect(5)") +
      "\nimport fs from 'node:fs'; test('race', () => { if (!fs.existsSync('flag')) { fs.writeFileSync('flag', ''); throw Error('once'); } });" +
      "\ntest('brand new', () => expect(true).toBe(false));",
  );
  const result = run(repo, "--retries", "2", "--", "vitest", "run");
  assert.equal(result.status, 2, result.stderr + result.stdout);
  const report = JSON.parse(result.stdout);
  const byName = Object.fromEntries(report.failures.map((f) => [f.name, f]));
  assert.equal(byName.tax.verdict, "also-on-base");
  assert.deepEqual(report.summary, {
    total: 4, failed: 4, branchOnly: 0, alsoOnBase: 1, retryPassed: 1, inconclusive: 2,
  });
  assert.equal(byName.total.verdict, "unknown");
  assert.equal(byName.total.reason, "Different failure on baseline");
  assert.equal(byName.race.verdict, "retry-passed");
  assert.deepEqual(byName.race.retries, ["passed"]);
  assert.equal(byName["brand new"].baseStatus, "missing");
});

test("marks a dependency mismatch incomplete and releases the failed comparison", (t) => {
  const repo = fixture(green);
  t.after(repo.cleanup);
  const before = repo.git("worktree", "list", "--porcelain");
  repo.write("package-lock.json", "{}");
  repo.write("math.test.js", green.replace("expect(4)", "expect(5)"));
  const result = run(repo);
  assert.equal(result.status, 2);
  const report = JSON.parse(result.stdout);
  assert.match(report.problems.join(" "), /package-lock.json differs/);
  assert.equal(report.diagnostics[0].code, "checkout");
  assert.equal(report.failures[0].verdict, "unknown");
  assert.equal(repo.git("worktree", "list", "--porcelain"), before);
});

test("a test file that fails during import is not a clean run", (t) => {
  const repo = fixture("throw Error('bad setup');");
  t.after(repo.cleanup);
  const result = run(repo);
  assert.equal(result.status, 2);
  assert.match(JSON.parse(result.stdout).problems.join(" "), /bad setup/);
});

test("a comparison that did not launch still gives machine-readable diagnostics", (t) => {
  const repo = fixture(green);
  t.after(repo.cleanup);
  const result = run(repo, "--", "vitest", "run", "--does-not-exist");
  assert.equal(result.status, 2);
  assert.match(JSON.parse(result.stdout).problems[0], /report|unknown option/i);
});

test("a new test file cannot block comparison of existing failures", (t) => {
  const repo = fixture(green);
  t.after(repo.cleanup);
  const red = green.replace("expect(4)", "expect(5)");
  repo.write("math.test.js", red);
  repo.write("new.test.js", red);
  const result = run(repo);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.problems, []);
  assert.equal(report.failures.find((f) => f.file === "new.test.js").baseStatus, "missing");
  assert.equal(report.failures.find((f) => f.file === "new.test.js").fileChange, "added");
  assert.equal(report.failures.find((f) => f.file === "math.test.js").verdict, "branch-only");
});

test("marks the specific failing line touched by a diff without changing attribution", (t) => {
  const source = [
    "import { test, expect } from 'vitest';",
    "test('subtotal', () => {",
    "  expect(4).toBe(4);",
    "});",
    "test('tax', () => { throw Error('existing'); });",
  ].join("\n");
  const repo = fixture(source);
  t.after(repo.cleanup);
  repo.write("math.test.js", source.replace("toBe(4)", "toBe(5)"));
  const result = run(repo, "--base", "HEAD");
  assert.equal(result.status, 1, result.stdout);
  const { baseRef, baseMode, failures } = JSON.parse(result.stdout);
  assert.equal(baseRef, "HEAD");
  assert.equal(baseMode, "exact");
  const subtotal = failures.find((item) => item.name === "subtotal");
  assert.equal(subtotal.verdict, "branch-only");
  assert.equal(subtotal.line, 2);
  assert.equal(subtotal.failureLine, 3);
  assert.deepEqual(subtotal.changedLines, [3]);
  const tax = failures.find((item) => item.name === "tax");
  assert.equal(tax.verdict, "also-on-base");
  assert.equal(tax.fileChange, "modified");
  assert.deepEqual(tax.changedLines, []);
});

test("a root test resolves the linked workspace from the baseline", (t) => {
  const repo = fixture(
    "import value from 'shared'; " + green.replace("expect(4)", "expect(value)"),
  );
  t.after(repo.cleanup);
  repo.write("package.json", JSON.stringify({ type: "module", workspaces: ["shared"] }));
  mkdirSync(join(repo.cwd, "shared"));
  repo.write(
    "shared/package.json",
    JSON.stringify({ name: "shared", type: "module", main: "index.js" }),
  );
  repo.write("shared/index.js", "export default 4;");
  repo.git("add", "package.json", "shared");
  repo.git("commit", "--no-gpg-sign", "-qm", "Workspace");
  repo.write("shared/index.js", "export default 5;");
  const modules = join(repo.cwd, "node_modules");
  unlinkSync(modules);
  mkdirSync(modules);
  symlinkSync(join(import.meta.dirname, "../node_modules/vitest"), join(modules, "vitest"));
  symlinkSync("../shared", join(modules, "shared"));
  const result = run(repo, "--base", "HEAD");
  const report = JSON.parse(result.stdout);
  assert.equal(result.status, 1, result.stdout);
  assert.equal(report.failures[0]?.verdict, "branch-only");
  assert.equal(report.failures[0].baseStatus, "passed");
  assert.deepEqual(report.problems, []);
});

test("uses a hoisted runner and allows unrelated package metadata edits", (t) => {
  const repo = fixture(green);
  t.after(repo.cleanup);
  mkdirSync(join(repo.cwd, "app"));
  repo.git("mv", "math.test.js", "app/math.test.js");
  repo.git("commit", "--no-gpg-sign", "-qm", "Move tests");
  const pkg = JSON.parse(readFileSync(join(repo.cwd, "package.json")));
  repo.write("package.json", JSON.stringify({ ...pkg, description: "new description" }));
  repo.write("app/math.test.js", green.replace("expect(4)", "expect(5)"));
  const result = run({ cwd: join(repo.cwd, "app") }, "--base", "HEAD");
  assert.equal(JSON.parse(result.stdout).failures[0]?.verdict, "branch-only", result.stdout);
});

test("an entirely new file has no comparable baseline", (t) => {
  const repo = fixture(green);
  t.after(repo.cleanup);
  repo.write("new.test.js", green.replace("expect(4)", "expect(5)"));
  const result = run(repo);
  const report = JSON.parse(result.stdout);
  assert.equal(report.failures[0].baseStatus, "missing", result.stdout);
  assert.deepEqual(report.problems, []);
});

test("--apply-tests-to-base overlays only persistent test files and keeps old source", (t) => {
  const repo = fixture(green);
  t.after(repo.cleanup);
  repo.write("value.js", "export default 4;");
  repo.git("add", "value.js");
  repo.git("commit", "--no-gpg-sign", "-qm", "Original value");
  repo.write("value.js", "export default 5;");
  repo.write("math.test.js", green.replace("expect(4)", "expect(5)"));
  mkdirSync(join(repo.cwd, "new"));
  repo.write("new/add.spec.ts", "import value from '../value.js';" + green.replace("expect(4)", "expect(value)"));
  repo.write("control.test.js", green);
  const before = repo.git("worktree", "list", "--porcelain");
  const edits = repo.git("status", "--porcelain");
  const result = run(repo, "--apply-tests-to-base", "--base", "HEAD");
  assert.equal(result.status, 1, result.stdout);
  const { appliedTests, failures } = JSON.parse(result.stdout);
  assert.deepEqual(appliedTests.sort(), ["math.test.js", "new/add.spec.ts"]);
  assert.equal(failures.find((f) => f.file === "math.test.js").verdict, "also-on-base");
  assert.equal(failures.find((f) => f.file === "new/add.spec.ts").verdict, "branch-only");
  assert.equal(repo.git("worktree", "list", "--porcelain"), before);
  assert.equal(repo.git("status", "--porcelain"), edits);
  assert.equal(readFileSync(join(repo.cwd, "value.js"), "utf8"), "export default 5;");
});

test("retries only the failing file when multiple files are selected", (t) => {
  const repo = fixture(green);
  t.after(repo.cleanup);
  repo.write(
    "control.test.js",
    green + "\nimport fs from 'node:fs'; fs.appendFileSync('visits', 'x');",
  );
  repo.write("math.test.js", green.replace("expect(4)", "expect(5)"));
  const result = run(repo, "--", "vitest", "run", "math.test.js", "control.test.js");
  assert.equal(result.status, 1, result.stdout);
  assert.equal(readFileSync(join(repo.cwd, "visits"), "utf8"), "x");
});

test("a runner error with green assertions is still incomplete", (t) => {
  const repo = fixture(green + "\nPromise.reject(new Error('unhandled')); ");
  t.after(repo.cleanup);
  const result = run(repo);
  assert.equal(result.status, 2, result.stdout);
  assert.match(JSON.parse(result.stdout).problems.join(" "), /unhandled|exited|failed/i);
});

test("an incomplete Markdown report keeps diagnostics on stderr and omits runner output", (t) => {
  const repo = fixture("throw Error('local detail');");
  t.after(repo.cleanup);
  const result = spawnSync(process.execPath, [cli, "--markdown"], {
    cwd: repo.cwd,
    encoding: "utf8",
  });
  assert.equal(result.status, 2);
  assert.doesNotMatch(result.stdout, /local detail/);
  assert.match(result.stderr, /local detail/);
});

test("baseline retries require consistent statuses and errors across all attempts", (t) => {
  const repo = fixture(
    green + `
    import { appendFileSync, readFileSync } from 'node:fs';
    appendFileSync('visits', 'x');
    const visit = readFileSync('visits', 'utf8').length;
    test('old', () => { throw Error('old'); });
    test('pass then fail', () => { if (visit > 1) throw Error('broken'); });
    test('fail then pass', () => { if (visit === 1) throw Error('broken'); });
    test('changing', () => { throw Error(visit === 1 ? 'broken' : 'changed'); });
    test.skipIf(visit === 2)('skips', () => {});
    if (visit === 1) test('disappears', () => {});`,
  );
  t.after(repo.cleanup);
  repo.write(
    "math.test.js",
    green.replace("expect(4)", "expect(5)") + `
    test('old', () => { throw Error('old'); });
    for (const name of ['pass then fail', 'fail then pass', 'changing', 'skips', 'disappears']) {
      test(name, () => { throw Error('broken'); });
    }`,
  );
  const before = repo.git("worktree", "list", "--porcelain");
  const result = run(repo, "--base-retries", "2");
  assert.equal(result.status, 2, result.stderr);
  const { failures, stages, problems } = JSON.parse(result.stdout);
  assert.deepEqual(problems, []);
  assert.deepEqual(
    stages.map((s) => s.stage),
    ["initial", "retry-1", "baseline", "baseline-1", "baseline-2"],
  );
  assert.ok(stages.every((s) => Number.isFinite(s.durationMs) && s.durationMs >= 0));
  const byName = Object.fromEntries(failures.map((f) => [f.name, f]));
  assert.equal(byName.total.verdict, "branch-only");
  assert.equal(byName.old.verdict, "also-on-base");
  assert.deepEqual(
    byName.total.runs.base.map((r) => r.status),
    ["passed", "passed", "passed"],
  );
  assert.deepEqual(
    byName.old.runs.current.map((r) => r.error),
    ["Error: old", "Error: old"],
  );
  for (const name of ["pass then fail", "fail then pass", "changing"]) {
    assert.equal(byName[name].verdict, "unknown");
    assert.equal(byName[name].reasonCode, "base-unstable");
  }
  assert.equal(byName.changing.runs.base[1].error, "Error: changed");
  assert.equal(byName.skips.reasonCode, "base-skipped");
  assert.equal(byName.disappears.reasonCode, "base-missing");
  assert.equal(repo.git("worktree", "list", "--porcelain"), before);
});

test("a changed failure on retry preserves both errors and skips the baseline", (t) => {
  const repo = fixture(`
    import { test } from 'vitest';
    import { existsSync, writeFileSync } from 'node:fs';
    test('changes', () => {
      const message = existsSync('flag') ? 'second' : 'first';
      writeFileSync('flag', '');
      throw Error(message);
    });`);
  t.after(repo.cleanup);
  const result = run(repo, "--base", "invalid");
  assert.equal(result.status, 2, result.stderr);
  const { failures, base, problems } = JSON.parse(result.stdout);
  const [failure] = failures;
  assert.equal(base, null);
  assert.deepEqual(problems, []);
  assert.equal(failure.reasonCode, "retry-changed");
  assert.deepEqual(
    failure.runs.current.map((r) => r.error),
    ["Error: first", "Error: second"],
  );
  assert.deepEqual(failure.runs.base, []);
});

test("rejects invalid baseline retry counts before starting Vitest", () => {
  for (const value of ["-1", "6", "1.5"]) {
    const result = spawnSync(process.execPath, [cli, "--base-retries=" + value], {
      encoding: "utf8",
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--base-retries must be/);
  }
});

test("duplicate names only block cases that need a comparison", (t) => {
  const source = green + "test('same', () => {}); test('same', () => {});";
  const repo = fixture(source);
  t.after(repo.cleanup);
  assert.equal(run(repo).status, 0);
  const verified = JSON.parse(run(repo, "--verify-fix").stdout);
  assert.equal(verified.exitCode, 2);
  assert.equal(verified.diagnostics[0].code, "duplicate-name");
  repo.write("math.test.js", source.replace("expect(4)", "expect(5)"));
  const report = JSON.parse(run(repo).stdout);
  assert.equal(report.exitCode, 1);
  assert.deepEqual(report.diagnostics, []);
  assert.equal(report.failures[0].verdict, "branch-only");

  repo.write("math.test.js", green + "test('same', () => { throw Error('new'); });");
  const ambiguous = JSON.parse(run(repo).stdout);
  assert.equal(ambiguous.exitCode, 2);
  assert.equal(ambiguous.failures[0].reasonCode, "duplicate-name");
  assert.equal(ambiguous.diagnostics[0].stage, "baseline");
});

test("a broken suite and duplicate names leave unique failures comparable", (t) => {
  const repo = fixture(green);
  t.after(repo.cleanup);
  repo.write("bad.test.js", "throw Error('bad setup');");
  repo.write(
    "math.test.js",
    green.replace("expect(4)", "expect(5)") +
      "test('same', () => { throw Error('a'); }); test('same', () => { throw Error('b'); });",
  );
  const result = run(repo);
  assert.equal(result.status, 2, result.stdout);
  const { failures, problems, diagnostics } = JSON.parse(result.stdout);
  assert.match(problems.join(" "), /bad setup/);
  assert.match(problems.join(" "), /Duplicate test name/);
  assert.ok(diagnostics.some((d) => d.code === "duplicate-name" && d.name === "same"));
  assert.ok(diagnostics.some((d) => d.code === "suite-error" && d.file === "bad.test.js"));
  assert.equal(failures.find((f) => f.name === "total").verdict, "branch-only");
  const duplicates = failures.filter((f) => f.name === "same");
  assert.equal(duplicates.length, 2);
  for (const failure of duplicates) {
    assert.equal(failure.verdict, "unknown");
    assert.equal(failure.reasonCode, "duplicate-name");
    assert.deepEqual(failure.retries, []);
  }
});

test("suite failures during retries and baseline checks only block the affected files", (t) => {
  const repo = fixture(green);
  t.after(repo.cleanup);
  repo.write("base.test.js", "throw Error('broken base');");
  repo.git("add", "base.test.js");
  repo.git("commit", "--no-gpg-sign", "-qm", "Broken suite on baseline");
  const red = green.replace("expect(4)", "expect(5)");
  repo.write("math.test.js", red);
  repo.write("base.test.js", red);
  repo.write(
    "retry.test.js",
    red +
      "import fs from 'node:fs'; if (fs.existsSync('flag')) throw Error('broken retry');" +
      "fs.writeFileSync('flag', '');",
  );
  const result = run(repo, "--base", "HEAD", "--base-retries", "1");
  assert.equal(result.status, 2, result.stdout);
  const { failures, problems } = JSON.parse(result.stdout);
  assert.match(problems.join(" "), /retry-1: .*broken retry/);
  assert.match(problems.join(" "), /baseline: .*broken base/);
  const byFile = Object.fromEntries(failures.map((f) => [f.file, f]));
  assert.equal(byFile["math.test.js"].verdict, "branch-only");
  assert.equal(byFile["math.test.js"].runs.base.length, 2);
  assert.equal(byFile["retry.test.js"].reasonCode, "suite-error");
  assert.equal(byFile["base.test.js"].reasonCode, "suite-error");
});

test("--only filters JSON and saved Markdown while hidden unknowns still exit 2", (t) => {
  const repo = fixture(green);
  t.after(repo.cleanup);
  repo.write(
    "math.test.js",
    green.replace("expect(4)", "expect(5)") + "test('new tax', () => { throw Error('new'); });",
  );
  const result = run(repo, "--quiet", "--only", "branch-only,retry-passed", "--report", "out.md");
  assert.equal(result.status, 2, result.stdout);
  assert.equal(result.stderr, "");
  const report = JSON.parse(result.stdout);
  assert.equal(report.totalFailures, 2);
  assert.equal(report.summary.inconclusive, 1);
  assert.equal(report.summary.failed, 2);
  assert.equal(report.summary.branchOnly, 1);
  assert.deepEqual(report.failures.map((item) => item.name), ["total"]);
  const markdown = readFileSync(join(repo.cwd, "out.md"), "utf8");
  assert.match(markdown, /Showing 1 of 2/);
  assert.match(markdown, /math\.test\.js:1/);
  assert.doesNotMatch(markdown, /new tax|AssertionError/);
});

test("--diagnose groups only visible failures while hidden failures still gate the run", (t) => {
  const repo = fixture(green);
  t.after(repo.cleanup);
  const source = "import {test} from 'vitest';\n" +
    "test('hidden', () => {throw Error('secret ECONNREFUSED')});\n" +
    "test('one', () => {});\n" +
    "test('two', () => {});";
  repo.write("math.test.js", source);
  repo.git("commit", "--no-gpg-sign", "-qam", "Existing failure");
  repo.write("math.test.js", source.replaceAll("{}", "{throw Error('secret ECONNREFUSED')}"));
  const result = run(repo, "--base=HEAD", "--diagnose", "--only=branch-only", "--fail-on=also-on-base", "--report=out.md");
  assert.equal(result.status, 1, result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.summary.failed, 3);
  assert.deepEqual(report.failures.map((test) => test.name), ["one", "two"]);
  assert.equal(report.diagnosis.length, 1);
  const [pattern] = report.diagnosis;
  assert.equal(pattern.category, "connection");
  assert.equal(pattern.match, "exact");
  assert.deepEqual(pattern.members, [0, 1]);
  assert.match(pattern.hint, /changed test lines/);
  const markdown = readFileSync(join(repo.cwd, "out.md"), "utf8");
  assert.match(markdown, /2 failures · exact match/);
  assert.doesNotMatch(markdown + JSON.stringify(pattern), /secret|ECONNREFUSED|hidden/);
});

test("quiet terminal mode keeps the verdict counts and suppresses details and progress", (t) => {
  const repo = fixture(green);
  t.after(repo.cleanup);
  repo.write("math.test.js", green.replace("expect(4)", "expect(5)"));
  const result = spawnSync(process.execPath, [cli, "--quiet", "--no-color"], {
    cwd: repo.cwd,
    encoding: "utf8",
  });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /Branch only  1/);
  assert.doesNotMatch(result.stdout, /\x1b|math\.test|AssertionError|Rerun/);
});

test("invalid report options fail before launching Vitest", () => {
  for (const args of [["--only=constructor"], ["--only=unknown,"], ["--verbose", "--quiet"]]) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--only expects|Choose --quiet or --verbose/);
    assert.doesNotMatch(result.stderr, /Running tests/);
  }
});

test("--fail-on gates on the full run even when the display hides matching tests", (t) => {
  const repo = fixture(green);
  t.after(repo.cleanup);
  repo.write(
    "math.test.js",
    green.replace("expect(4)", "expect(5)") + "test('new', () => { throw Error('no base'); });",
  );
  const result = run(repo, "--only", "unknown", "--fail-on", "branch-only");
  assert.equal(result.status, 1, result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.exitCode, 1);
  assert.deepEqual(report.failOn, ["branch-only"]);
  assert.deepEqual(report.failures.map((item) => item.verdict), ["unknown"]);
  const strict = run(repo, "--fail-on=branch-only,unknown");
  assert.equal(strict.status, 2, strict.stdout);
});

test("--fail-on can accept existing failures but cannot suppress a broken run", (t) => {
  const repo = fixture(green.replace("expect(4)", "expect(5)"));
  t.after(repo.cleanup);
  const result = run(repo, "--fail-on", "branch-only");
  assert.equal(result.status, 0, result.stdout);
  assert.equal(JSON.parse(result.stdout).failures[0].verdict, "also-on-base");
  assert.equal(run(repo, "--fail-on", "any").status, 1);
  repo.write("math.test.js", "throw Error('broken setup');");
  const broken = run(repo, "--fail-on", "branch-only");
  assert.equal(broken.status, 2, broken.stdout);
  assert.equal(JSON.parse(broken.stdout).exitCode, 2);
});

test("--fail-on rejects typos and combinations with any", () => {
  for (const value of ["", "any,unknown", "branch", "constructor"]) {
    const result = spawnSync(process.execPath, [cli, "--fail-on=" + value], { encoding: "utf8" });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--fail-on expects/);
    assert.doesNotMatch(result.stderr, /Running tests/);
  }
});

test("JSON usage errors have a versioned report and bypass Vitest", () => {
  const result = run({ cwd: process.cwd() }, "--fail-on=typo");
  assert.equal(result.status, 2);
  const report = JSON.parse(result.stdout);
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.exitCode, 2);
  assert.equal(report.diagnostics[0].code, "usage");
  assert.equal(report.summary.total, 0);
  assert.deepEqual(report.stages, []);
});

test("report write errors retain the filtered JSON evidence and protect existing files", (t) => {
  const repo = fixture(green.replace("expect(4)", "expect(5)"));
  t.after(repo.cleanup);
  repo.write("existing.md", "original");
  const result = run(repo, "--only=also-on-base", "--fail-on=branch-only", "--report=existing.md");
  const report = JSON.parse(result.stdout);
  assert.equal(result.status, 2);
  assert.equal(report.exitCode, 2);
  assert.equal(report.diagnostics[0].code, "report-write");
  assert.equal(report.summary.alsoOnBase, 1);
  assert.equal(report.failures.length, 1);
  assert.equal(readFileSync(join(repo.cwd, "existing.md"), "utf8"), "original");
});
