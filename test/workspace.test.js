import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { cli } from "../scripts/fixture.js";
import { workspaceFixture } from "../scripts/workspace-fixture.js";
import { withCheckout } from "../src/git.js";
import { render } from "../src/report.js";
import { workspaces } from "../src/workspace.js";

function run(cwd, ...args) {
  const result = spawnSync(process.execPath, [cli, "--json", "--quiet", "--base=HEAD", ...args], {
    cwd, encoding: "utf8", timeout: 45000,
  });
  assert.ifError(result.error);
  const report = JSON.parse(result.stdout);
  assert.equal(result.status, report.exitCode, result.stderr);
  return report;
}

for (const [manager, runner] of [["npm", "vitest"], ["pnpm", "jest"]]) {
  test(manager + " subpackage compares the imported core implementation on each revision", (t) => {
    const repo = workspaceFixture(manager, runner);
    t.after(repo.cleanup);
    const before = repo.git("worktree", "list", "--porcelain");
    const edits = repo.git("diff");
    repo.write("wasitme.config.json", JSON.stringify({ runner, baseRetries: 1, failOn: "branch-only" }));
    const report = run(repo.web);
    assert.deepEqual(report.failOn, ["branch-only"]);
    assert.equal(report.exitCode, 1, JSON.stringify(report));
    assert.deepEqual(report.workspace, { name: "@shop/web", path: "packages/web", cwd: "." });
    assert.equal(report.failures[0].verdict, "branch-only");
    assert.deepEqual(report.failures[0].runs.base.map((run) => run.status), ["passed", "passed"]);
    assert.equal(repo.git("diff"), edits);
    assert.equal(repo.git("worktree", "list", "--porcelain"), before);
  });
}

test("--workspace selects a scoped package and keeps reports relative to the caller", (t) => {
  const repo = workspaceFixture("npm", "jest");
  t.after(repo.cleanup);
  repo.write("packages/core/unrelated.test.js", "throw Error('outside selected package');");
  const report = run(repo.cwd, "--workspace", "@shop/web", "--report=check.md", "--", "npm", "test");
  assert.equal(report.exitCode, 1, JSON.stringify(report));
  assert.equal(report.runner, "jest");
  assert.deepEqual(report.workspace, { name: "@shop/web", path: "packages/web", cwd: "packages/web" });
  assert.equal(report.total, 1);
  assert.equal(report.failures[0].file, "cart.test.js");
  assert.equal(report.failures[0].verdict, "branch-only");
  const markdown = readFileSync(join(repo.cwd, "check.md"), "utf8");
  assert.match(markdown, /@shop\/web · packages\/web/);
  const command = render(report, false, { width: 500 }).split("Rerun  ")[1];
  assert.match(command, /^\(cd \.\/packages\/web && npm test/);
  const rerun = spawnSync("sh", ["-c", command], { cwd: repo.cwd, encoding: "utf8", timeout: 20000 });
  assert.equal(rerun.status, 1, rerun.stderr);
  assert.match(rerun.stderr, /cart total/);
  assert.doesNotMatch(rerun.stderr, /outside selected package/);
});

test("workspace paths select the right source for new regression tests and Git metadata", (t) => {
  const repo = workspaceFixture("pnpm", "vitest", true);
  t.after(repo.cleanup);
  repo.write("pnpm-workspace.yaml", "packages: ['{packages,apps}/*', '!packages/{excluded,legacy}']\n");
  repo.git("add", "pnpm-workspace.yaml");
  repo.git("commit", "--no-gpg-sign", "-qm", "Inline package list");
  mkdirSync(join(repo.cwd, "packages/excluded"));
  repo.write("packages/excluded/package.json", JSON.stringify({ name: "@shop/web" }));
  const report = run(repo.core, "--workspace=./packages/web/", "--verify-fix", "--timings");
  assert.deepEqual(report.stages.map(({ stage }) => stage), [
    "workspace", "initial", "retry-1", "base-resolution", "test-changes", "checkout",
    "dependencies", "apply-tests", "baseline", "cleanup",
  ]);
  assert.ok(report.stages.every(({ durationMs }) => Number.isInteger(durationMs) && durationMs >= 0));
  assert.equal(report.exitCode, 0, JSON.stringify(report));
  assert.equal(report.workspace.cwd, "../web");
  assert.deepEqual(report.appliedTests, ["cart.test.js"]);
  assert.equal(report.verification[0].verdict, "verified-fix");
  assert.equal(report.verification[0].fileChange, "added");
  assert.deepEqual(report.verification[0].changedLines, [3]);
});

test("npm brace patterns include sibling packages with dependencies installed at an intermediate level", (t) => {
  const repo = workspaceFixture("npm");
  t.after(repo.cleanup);
  repo.write("package.json", JSON.stringify({ workspaces: ["packages/*", "libs/{one,two}/*"] }));
  mkdirSync(join(repo.cwd, "libs/one/utils"), { recursive: true });
  repo.write("libs/one/utils/package.json", JSON.stringify({ name: "utils" }));
  repo.write("libs/one/utils/index.js", "module.exports = require('factor');");
  mkdirSync(join(repo.cwd, "libs/one/node_modules"));
  repo.write("libs/one/node_modules/factor.js", "module.exports = 4;");
  symlinkSync("../libs/one/utils", join(repo.cwd, "node_modules/utils"));
  repo.write("packages/core/index.js", "exports.total = price => price * require('utils');");
  repo.git("add", "package.json", "libs", "packages/core/index.js");
  repo.git("commit", "--no-gpg-sign", "-qm", "Consume a nested sibling");
  repo.write("packages/core/index.js", "exports.total = price => price + require('utils');");
  const report = run(repo.web);
  assert.equal(report.failures[0]?.verdict, "branch-only", JSON.stringify(report));
});

test("brace expansion validates each alternative and bounds the product", (t) => {
  const repo = workspaceFixture("npm");
  t.after(repo.cleanup);
  for (const pattern of ["{packages,../other}/*", "packages/{core,}", "{a,b}/".repeat(9)]) {
    repo.write("package.json", JSON.stringify({ workspaces: [pattern] }));
    assert.throws(() => workspaces(repo.cwd), /workspace directory pattern/);
  }
});

test("ambiguous, excluded, missing or repeated workspace selectors never launch the runner", (t) => {
  const repo = workspaceFixture("npm");
  t.after(repo.cleanup);
  repo.write("package.json", JSON.stringify({ workspaces: { packages: ["packages/*", "!packages/hidden"] } }));
  for (const path of ["extra", "hidden"]) {
    mkdirSync(join(repo.cwd, "packages", path));
    repo.write("packages/" + path + "/package.json", JSON.stringify({ name: "@shop/web" }));
  }
  for (const selector of ["@shop/web", "packages/hidden", "../web", "unknown"]) {
    const report = run(repo.cwd, "--workspace=" + selector);
    assert.equal(report.exitCode, 2);
    assert.deepEqual(report.stages, []);
    assert.equal(report.diagnostics[0].code, "workspace");
    assert.match(report.problems[0], selector === "@shop/web" ? /Ambiguous/ : /Unknown/);
  }
  const repeated = run(repo.cwd, "--workspace=packages/extra", "--workspace=packages/web");
  assert.equal(repeated.diagnostics[0].code, "usage");
});

test("external peer imports and absolute workspace links resolve inside the checkout", async (t) => {
  const repo = workspaceFixture("npm");
  const original = process.cwd();
  t.after(() => {
    process.chdir(original);
    repo.cleanup();
  });
  process.chdir(repo.web);
  const modules = join(repo.cwd, "node_modules");
  mkdirSync(join(modules, "plugin"));
  repo.write("node_modules/plugin/index.js", "module.exports = require.resolve('@shop/core');");
  symlinkSync(repo.core, join(modules, "alias"));
  const dest = join(repo.cwd, "temp");
  await withCheckout(repo.git("rev-parse", "HEAD"), dest, async (dir) => {
    const load = createRequire(join(dir, "package.json"));
    const expected = join(dest, "packages/core/index.js");
    assert.equal(load("plugin"), expected);
    assert.equal(load.resolve("alias"), expected);
    assert.equal(load("@shop/core").total(3, 4), 12);
  });
  assert.equal(existsSync(dest), false);
  assert.equal(realpathSync(join(modules, "alias")), repo.core);
});

test("changes to sibling dependency inputs abort comparison and clean up", (t) => {
  const repo = workspaceFixture("npm");
  t.after(repo.cleanup);
  const before = repo.git("worktree", "list", "--porcelain");
  repo.write("packages/core/package.json", JSON.stringify({ name: "@shop/core", version: "2.0.0" }));
  const report = run(repo.web, "--timings");
  assert.deepEqual(report.stages.slice(-2).map(({ stage }) => stage), ["dependencies", "cleanup"]);
  assert.equal(report.exitCode, 2);
  assert.match(report.problems[0], /packages\/core\/package.json differs/);
  assert.equal(report.failures[0].verdict, "unknown");
  assert.equal(repo.git("worktree", "list", "--porcelain"), before);
});

test("pnpm injected copies cannot be mistaken for baseline workspace sources", (t) => {
  const repo = workspaceFixture("pnpm");
  t.after(repo.cleanup);
  const link = join(repo.web, "node_modules/@shop/core");
  unlinkSync(link);
  mkdirSync(link);
  repo.write("packages/web/node_modules/@shop/core/index.js", readFileSync(join(repo.core, "index.js")));
  const report = run(repo.web);
  assert.equal(report.exitCode, 2, JSON.stringify(report));
  assert.match(report.problems[0], /workspace link for @shop\/core/);
  assert.equal(report.failures[0].runs.base.length, 0);
});
