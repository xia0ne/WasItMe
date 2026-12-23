import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cli, fixture } from "../scripts/fixture.js";
import { workspaceFixture } from "../scripts/workspace-fixture.js";

const filename = "wasitme.config.json";

function invoke(cwd, args, status = 0, input) {
  // Exercise the CLI's readline path with a deterministic stream of terminal answers.
  const nodeArgs = [];
  if (input !== undefined) {
    nodeArgs.push("--import", "data:text/javascript,process.stdin.isTTY=true;process.stdout.isTTY=true");
  }
  const result = spawnSync(process.execPath, [...nodeArgs, cli, ...args], {
    cwd, input, encoding: "utf8", timeout: 30000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, status, result.stderr + result.stdout);
  return args.includes("--json") ? JSON.parse(result.stdout) : result.stdout + result.stderr;
}

test("init previews and creates validated root defaults, protecting existing files", t => {
  const repo = workspaceFixture("pnpm", "jest");
  t.after(repo.cleanup);
  const path = join(repo.cwd, filename);
  const args = ["init", "--json", "--base=HEAD", "--retries=3", "--base-retries=2",
    "--retry-workers=auto", "--timeout=60", "--fail-on=branch-only,unknown"];
  const preview = invoke(repo.web, [...args, "--dry-run"]);
  assert.equal(preview.path, path);
  assert.equal(preview.written, false);
  assert.deepEqual(preview.config, {
    runner: "jest", base: "HEAD", retries: 3, baseRetries: 2,
    retryWorkers: "auto", timeout: 60, failOn: "branch-only,unknown",
  });
  assert.equal(existsSync(path), false);
  assert.equal(invoke(repo.web, args).written, true);
  assert.equal(existsSync(join(repo.web, filename)), false);
  assert.deepEqual(JSON.parse(readFileSync(path)), preview.config);
  const doctor = invoke(repo.web, ["doctor", "--json"]);
  assert.match(doctor.checks.find(check => check.name === "baseline").message, /^HEAD @ /);
  repo.write(filename, "existing contents");
  assert.match(invoke(repo.cwd, args, 2).error, /already exists/);
  assert.deepEqual(invoke(repo.cwd, [...args, "--dry-run"]), preview);
  assert.equal(readFileSync(path, "utf8"), "existing contents");
});

test("init rejects a dangling config symlink and invalid settings", t => {
  const repo = fixture("");
  t.after(repo.cleanup);
  const path = join(repo.cwd, filename);
  for (const arg of ["--runner=mocha", "--retries=0", "--retry-workers=0", "--timeout=1.2", "--fail-on=oops"]) {
    const result = invoke(repo.cwd, ["init", "--json", arg], 2);
    assert.equal(result.written, false);
    assert.match(result.error, /wasitme\.config\.json/);
    assert.equal(existsSync(path), false);
  }
  symlinkSync("absent", path);
  assert.match(invoke(repo.cwd, ["init", "-y"], 2), /already exists/);
  assert.equal(existsSync(join(repo.cwd, "absent")), false);
});

test("runner detection prefers the test script, then configuration, then dependencies without executing them", t => {
  const repo = fixture("test('ok', () => {});", "jest");
  t.after(repo.cleanup);
  assert.equal(invoke(repo.cwd, ["--json"]).runner, "jest");
  const preview = ["init", "--dry-run", "--json"];
  repo.write("package.json", "{}");
  assert.match(invoke(repo.cwd, preview, 2).error, /No runner detected/);
  const devDependencies = { "@playwright/test": "1" };
  repo.write("package.json", JSON.stringify({ devDependencies }));
  assert.equal(invoke(repo.cwd, preview).config.runner, "playwright");
  repo.write("vitest.config.mts", "throw Error('must not be loaded');");
  assert.equal(invoke(repo.cwd, preview).config.runner, "vitest");
  repo.write("package.json", JSON.stringify({ devDependencies, jest: {} }));
  assert.match(invoke(repo.cwd, preview, 2).error, /Multiple runners.*--runner/);
  assert.match(invoke(repo.cwd, ["--json"], 2).problems[0], /Multiple test runners.*--runner/);
  assert.equal(invoke(repo.cwd, [...preview, "--runner=jest"]).config.runner, "jest");
  repo.write("package.json", JSON.stringify({ scripts: { test: "playwright test --list" }, jest: {} }));
  assert.equal(invoke(repo.cwd, preview).config.runner, "playwright");
  const doctor = invoke(repo.cwd, ["doctor", "--json"]);
  assert.match(doctor.checks.find(check => check.name === "runner").message, /Playwright/);
});

test("init requires an explicit choice for a mixed workspace", t => {
  const repo = workspaceFixture("npm", "vitest");
  t.after(repo.cleanup);
  repo.write("packages/core/jest.config.cjs", "module.exports = {};");
  assert.match(invoke(repo.web, ["init", "--yes"], 2), /Multiple runners.*--runner/);
  assert.match(invoke(repo.web, ["init", "--yes", "--runner=jest"]), /Created/);
  assert.equal(JSON.parse(readFileSync(join(repo.cwd, filename))).runner, "jest");
});

test("terminal setup allows correction, cancellation and confirmation", t => {
  const repo = fixture("");
  t.after(repo.cleanup);
  const path = join(repo.cwd, filename);
  assert.match(invoke(repo.cwd, ["init"], 0, "\n\n\n\nn\n"), /cancelled/);
  assert.equal(existsSync(path), false);
  const output = invoke(repo.cwd, ["init"], 0, "\nHEAD\n9\n2\nbranch-only\ny\n");
  assert.match(output, /retries must be an integer/);
  assert.deepEqual(JSON.parse(readFileSync(path)), {
    runner: "vitest", base: "HEAD", retries: 2, baseRetries: 0, failOn: "branch-only",
  });
});

test("interactive reports require a terminal and preserve the failing exit code after browsing", t => {
  const repo = fixture("import { test, expect } from 'vitest'; test('cart', () => expect(1).toBe(1));");
  t.after(repo.cleanup);
  assert.match(invoke(repo.cwd, ["-i"], 2), /requires a terminal/);
  assert.match(invoke(repo.cwd, ["--interactive", "--json"], 2).problems[0], /standard terminal output/);
  repo.write("math.test.js", "import { test, expect } from 'vitest'; test('cart', () => expect(2).toBe(1));");
  const output = invoke(repo.cwd, ["-i", "--base=HEAD", "--no-color"], 1, "/missing\n/cart\n1\nq\n");
  assert.match(output, /No matching cases/);
  assert.match(output, /1\. branch-only .*cart/);
  assert.match(output, /Current  failed/);
  assert.match(output, /Base  passed/);
  assert.match(output, /Rerun/);
});
