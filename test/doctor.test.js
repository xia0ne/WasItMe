import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import Ajv from "ajv/dist/2020.js";
import configSchema from "../docs/config.schema.json" with { type: "json" };
import pkg from "../package.json" with { type: "json" };
import { cli, fixture } from "../scripts/fixture.js";
import { workspaceFixture } from "../scripts/workspace-fixture.js";

function inspect(cwd, ...args) {
  const result = spawnSync(process.execPath, [cli, "doctor", "--json", ...args], {
    cwd, encoding: "utf8", timeout: 10000,
  });
  assert.ifError(result.error);
  const report = JSON.parse(result.stdout);
  assert.equal(report.version, pkg.version);
  assert.equal(report.exitCode, result.status);
  assert.equal(result.status, report.checks.every((check) => check.ok) ? 0 : 2);
  return Object.fromEntries(report.checks.map((check) => [check.name, check]));
}

test("doctor inspects the selected workspace and installed links without running tests or creating worktrees", (t) => {
  const repo = workspaceFixture("pnpm", "jest");
  t.after(repo.cleanup);
  repo.write("wasitme.config.json", JSON.stringify({ runner: "jest", base: "HEAD" }));
  repo.write("packages/web/cart.test.js", "require('node:fs').writeFileSync('ran', 'yes');");
  const before = repo.git("worktree", "list", "--porcelain");
  const checks = inspect(repo.cwd, "--workspace=@shop/web");
  assert.ok(Object.values(checks).every((check) => check.ok), JSON.stringify(checks));
  assert.match(checks.baseline.message, /^HEAD @ /);
  assert.match(checks.runner.message, /Jest/);
  assert.equal(checks.directory.message, repo.web);
  unlinkSync(join(repo.web, "node_modules/@shop/core"));
  const invalid = inspect(repo.web, "--base=missing", "--runner=vitest");
  assert.equal(invalid.baseline.ok, false);
  assert.equal(invalid.runner.ok, false);
  assert.match(invalid.dependencies.message, /workspace link for @shop\/core/);
  assert.equal(inspect(repo.cwd, "--workspace=missing").directory.ok, false);
  assert.equal(existsSync(join(repo.web, "ran")), false);
  assert.equal(repo.git("worktree", "list", "--porcelain"), before);
});

test("project JSON Schema and CLI validation accept the same boundaries", (t) => {
  const repo = fixture("");
  t.after(repo.cleanup);
  const validate = new Ajv().compile(configSchema);
  const valid = [
    { retryWorkers: 1 }, { retryWorkers: "auto" },
    {}, { $schema: "./config.schema.json", runner: "vitest", retries: 1, baseRetries: 0, timeout: 1 },
    { runner: "jest", retries: 5, baseRetries: 5, timeout: 2147483, failOn: "branch-only, unknown" },
  ];
  const invalid = [
    { retryWorkers: "2" }, { retryWorkers: 0 }, { retryWorkers: 1.5 },
    { runner: "mocha" }, { base: " " }, { retries: 0 }, { baseRetries: 6 }, { timeout: 2147484 },
    { timeout: 1.5 }, { failOn: "any,unknown" }, { failOn: "" }, { unknown: true }, { $schema: 1 },
  ];
  for (const config of [...valid, ...invalid]) {
    const expected = valid.includes(config);
    assert.equal(validate(config), expected, JSON.stringify(config));
    repo.write("wasitme.config.json", JSON.stringify(config));
    assert.equal(inspect(repo.cwd).configuration.ok, expected, JSON.stringify(config));
  }
  assert.ok(inspect(repo.cwd, "--no-config").configuration.ok);
  const version = spawnSync(process.execPath, [cli, "--version"], { cwd: repo.cwd, encoding: "utf8" });
  assert.equal(version.stdout.trim(), pkg.version);
});
