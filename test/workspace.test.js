import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { cli } from "../scripts/fixture.js";
import { workspaceFixture } from "../scripts/workspace-fixture.js";
import { withCheckout } from "../src/git.js";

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
    const report = run(repo.web, "--runner", runner, "--base-retries=1");
    assert.equal(report.exitCode, 1, JSON.stringify(report));
    assert.equal(report.failures[0].verdict, "branch-only");
    assert.deepEqual(report.failures[0].runs.base.map((run) => run.status), ["passed", "passed"]);
    assert.equal(repo.git("diff"), edits);
    assert.equal(repo.git("worktree", "list", "--porcelain"), before);
  });
}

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
  const report = run(repo.web);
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
