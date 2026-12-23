import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { cli, fixture } from "../scripts/fixture.js";
import { workspaceFixture } from "../scripts/workspace-fixture.js";

function action(repo, inputs, args, workspace = repo.cwd) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("INPUT_")) delete env[key];
  }
  env.GITHUB_WORKSPACE = workspace;
  // Actions keeps these files outside the project's change set.
  env.GITHUB_OUTPUT = join(repo.cwd, ".git", "outputs");
  env.GITHUB_STEP_SUMMARY = join(repo.cwd, ".git", "summary");
  writeFileSync(env.GITHUB_OUTPUT, "previous=1\n");
  writeFileSync(env.GITHUB_STEP_SUMMARY, "Previous step text\n");
  for (const [name, value] of Object.entries(inputs)) env["INPUT_" + name.toUpperCase()] = value;
  const argv = args ? [cli, "--github", ...args] : [join(import.meta.dirname, "../bin/action.js")];
  const result = spawnSync(process.execPath, argv, { cwd: repo.cwd, env, encoding: "utf8", timeout: 30000 });
  assert.ifError(result.error);
  const summary = readFileSync(env.GITHUB_STEP_SUMMARY, "utf8");
  const output = readFileSync(env.GITHUB_OUTPUT, "utf8");
  assert.match(summary, /^Previous step text\n### WasItMe/);
  assert.match(output, /^previous=1\nexit-code=/);
  assert.ok(output.includes("exit-code=" + result.status + "\n"), result.stderr);
  return { ...result, summary, output };
}

test("GitHub annotations use workspace paths and distinguish tolerated failures from blocking ones", (t) => {
  const repo = workspaceFixture("npm");
  t.after(repo.cleanup);
  const result = action(repo, {
    base: "HEAD", workspace: "@shop/web", "fail-on": "unknown", timings: "true", diagnose: "true", "retry-workers": "auto",
    command: JSON.stringify(["vitest", "run", "cart.test.js", "-t", "cart total"]),
  });
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /::warning title=WasItMe,file=packages\/web\/cart.test.js,line=3::branch-only: cart total/);
  assert.match(result.output, /failed=1\nbranch-only=1/);
  assert.ok(result.output.includes("base-sha=" + repo.git("rev-parse", "HEAD")));
  assert.match(result.summary, /Stage timings/);
  assert.match(result.summary, /worker limit 1/);
  assert.match(result.summary, /Failure patterns \(1\)/);
  assert.doesNotMatch(result.summary + result.stdout, /AssertionError|Running tests/);
  const blocked = action(repo, {
    base: "HEAD", "working-directory": join(basename(repo.cwd), "packages/web"),
  }, undefined, dirname(repo.cwd));
  assert.equal(blocked.status, 1);
  assert.match(blocked.stdout, /::error title=WasItMe,file=packages\/web\/cart.test.js,line=3/);
});

test("GitHub bisect annotates the introducing commit and includes its details in the summary", (t) => {
  const repo = workspaceFixture("npm");
  t.after(repo.cleanup);
  repo.git("commit", "--no-gpg-sign", "-qam", "Break cart totals");
  const sha = repo.git("rev-parse", "HEAD").slice(0, 8);
  const result = action(repo, { base: "HEAD^", workspace: "@shop/web", bisect: "true" });
  assert.equal(result.status, 1, result.stdout);
  assert.ok(result.stdout.includes("branch-only: cart total · first bad " + sha));
  assert.ok(result.summary.includes("First bad  <code>" + sha + "</code>"));
  assert.match(result.summary, /Break cart totals/);
  assert.match(result.output, /failed=1\nbranch-only=1/);
});

test("GitHub reports changed selection across package boundaries for both runners", (t) => {
  for (const runner of ["vitest", "jest"]) {
    const repo = workspaceFixture("pnpm", runner);
    t.after(repo.cleanup);
    const result = action(repo, { base: "HEAD", workspace: "@shop/web", runner, changed: "true" });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.output, /branch-only=1/);
    if (runner === "vitest") {
      assert.match(result.output, /changed-mode=related/);
      assert.match(result.summary, /1 changed file · 1 related test file/);
    } else {
      assert.match(result.output, /changed-mode=full/);
      assert.match(result.summary, /Full test scope.*outside the selected directory/);
    }
  }
});

test("GitHub verification reports verified fixes separately from initial failures", (t) => {
  const repo = workspaceFixture("pnpm", "jest", true);
  t.after(repo.cleanup);
  const result = action(repo, { base: "HEAD", runner: "jest", workspace: "@shop/web", "verify-fix": "true" });
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.output, /verified-fixes=1/);
  assert.match(result.output, /failed=0/);
  assert.match(result.summary, /Verified fix/);
  assert.doesNotMatch(result.stdout, /::error|::warning/);
});

test("the action compares saved reports and keeps its comment token out of tests", (t) => {
  const source = "import {test, expect} from 'vitest'; test('total',()=>{ " +
    "expect(process.env['INPUT_GITHUB-TOKEN']).toBeUndefined(); expect(4).toBe(4) });";
  const repo = fixture(source);
  t.after(repo.cleanup);
  const before = action(repo, { "save-json": "before.json", "github-token": "private-test-token" });
  assert.equal(before.status, 0, before.stdout);
  repo.write("math.test.js", source.replace("expect(4)", "expect(5)"));
  const after = action(repo, { previous: "before.json", "save-json": "after.json", html: "test.html" });
  assert.equal(after.status, 1, after.stdout);
  assert.match(after.output, /branch-only-delta=1\n/);
  assert.match(after.summary, /Since previous report .*\+1 branch only/);
  assert.match(readFileSync(join(repo.cwd, "test.html"), "utf8"), /\+1 branch only/);
  const saved = JSON.parse(readFileSync(join(repo.cwd, "after.json")));
  assert.equal(saved.delta.branchOnly, 1);
  const invalid = action(repo, { previous: "package.json", "save-json": "after.json" });
  assert.equal(invalid.status, 2);
  assert.match(invalid.stdout, /previous-report/);
  assert.match(invalid.stdout, /json-write/);
  assert.deepEqual(JSON.parse(readFileSync(join(repo.cwd, "after.json"))), saved);
});

test("--github escapes workflow commands and uses the assertion line", (t) => {
  const source = "import {test, expect} from 'vitest';\n" +
    "test('price 50%\\n::error::bad', () => {\n  expect(4).toBe(3);\n});";
  const repo = fixture(source);
  t.after(repo.cleanup);
  repo.git("mv", "math.test.js", "math,50%.test.js");
  repo.git("commit", "--no-gpg-sign", "-qm", "Rename");
  const result = action(repo, {}, ["--base=HEAD"]);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /file=math%2C50%25.test.js,line=3::also-on-base: price 50%25%0A::error::bad/);
  assert.doesNotMatch(result.stdout, /\n::error::bad/);
});

test("GitHub reports bad inputs and configuration as exit 2 without starting tests", (t) => {
  const repo = fixture("throw Error('unexpected runner');");
  t.after(repo.cleanup);
  for (const inputs of [{ command: "npm test" }, { retries: "0" }, { "working-directory": ".." }, { cache: "yes" }]) {
    const result = action(repo, inputs);
    assert.equal(result.status, 2);
    assert.match(result.stdout, /::error title=WasItMe::usage/);
    assert.match(result.output, /total=0/);
    assert.match(result.summary, /Analysis incomplete/);
  }
});
