import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Ajv from "ajv/dist/2020.js";
import pkg from "../package.json" with { type: "json" };
import { fixture } from "./fixture.js";
import { workspaceFixture } from "./workspace-fixture.js";

const temp = mkdtempSync(join(tmpdir(), "wasitme-install-"));
const installed = join(temp, "node_modules/wasitme");
const cli = join(temp, "node_modules/.bin/wasitme");

function install() {
  const options = { cwd: temp, encoding: "utf8" };
  const archive = execFileSync(process.execPath, [join(import.meta.dirname, "pack-release.js")], options).trim();
  const tarball = join(temp, archive);
  const npx = [
    "--offline", "--yes", "--cache", join(temp, "cache"), "--package=" + tarball, "wasitme",
  ];
  assert.equal(execFileSync("npx", [...npx, "--version"], options).trim(), pkg.version);
  const demo = JSON.parse(execFileSync("npx", [...npx, "demo", "--quiet", "--json"], options));
  assert.equal(demo.runner, "demo");
  assert.deepEqual(demo.summary, {
    total: 4, failed: 4, branchOnly: 1, alsoOnBase: 1, retryPassed: 1, inconclusive: 1,
  });
  const prefix = join(temp, "global");
  execFileSync("npm", [
    "install", "--global", "--prefix", prefix, "--offline", "--no-audit", "--no-fund", "--ignore-scripts", tarball,
  ], options);
  assert.equal(execFileSync(join(prefix, "bin/wasitme"), ["--version"], options).trim(), pkg.version);
  assert.match(execFileSync(join(prefix, "bin/wasitme"), ["help"], options), /wasitme demo/);
  execFileSync("npm", [
    "install", "--offline", "--no-audit", "--no-fund", "--ignore-scripts", "--no-save", tarball,
  ], { cwd: temp });
  const manifest = JSON.parse(readFileSync(join(installed, "package.json")));
  assert.equal(manifest.name, "wasitme");
  assert.ok(!manifest.private);
  assert.equal(manifest.publishConfig.access, "public");
  assert.equal(manifest.publishConfig.registry, "https://registry.npmjs.org/");
  assert.equal(manifest.license, "MIT");
  for (const file of ["README.md", "README_CN.md"]) {
    const readme = readFileSync(join(installed, file), "utf8");
    assert.ok(readme.includes("https://cdn.jsdelivr.net/npm/wasitme@" + pkg.version + "/docs/hero.gif"));
  }
  assert.deepEqual(manifest.dependencies ?? {}, {});
  for (const file of ["action.yml", "bin/action.js", "skills/wasitme/SKILL.md", "README.md", "README_CN.md", "LICENSE"]) {
    assert.ok(existsSync(join(installed, file)), "Missing from installed package: " + file);
  }
  assert.equal(execFileSync(cli, ["--version"], { cwd: temp, encoding: "utf8" }).trim(), pkg.version);
  const input = [
    { id: 0, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "smoke", version: "1" } } },
    { method: "notifications/initialized" },
    { id: 1, method: "tools/list" },
  ].map(message => JSON.stringify({ jsonrpc: "2.0", ...message })).join("\n") + "\n";
  const messages = execFileSync("npx", ["--offline", "wasitme", "mcp"], { ...options, input, timeout: 15000 });
  const [init, list] = messages.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(init.result.serverInfo.version, pkg.version);
  assert.equal(list.result.tools.length, 5);
  const schema = JSON.parse(readFileSync(join(installed, "docs/report.schema.json")));
  const validate = new Ajv().compile(schema);
  assert.ok(validate(demo), JSON.stringify(validate.errors));
  return validate;
}

function initialize(repo, runner) {
  const result = JSON.parse(execFileSync(cli, ["init", "--yes", "--base=HEAD", "--json"], { cwd: repo.cwd }));
  assert.equal(result.written, true);
  assert.equal(result.config.runner, runner);
  execFileSync(cli, ["doctor"], { cwd: repo.cwd });
}

function compare(repo, args, validate, expectedExit) {
  const before = repo.git("status", "--porcelain");
  const worktrees = repo.git("worktree", "list", "--porcelain");
  const result = spawnSync(cli, ["--quiet", "--json", ...args], {
    cwd: repo.cwd, encoding: "utf8", timeout: 60000, env: { ...process.env, TMPDIR: temp },
  });
  assert.ifError(result.error);
  assert.equal(result.status, expectedExit, result.stderr + result.stdout);
  const report = JSON.parse(result.stdout);
  assert.ok(validate(report), JSON.stringify(validate.errors));
  assert.equal(report.exitCode, expectedExit);
  assert.equal(repo.git("status", "--porcelain"), before);
  assert.equal(repo.git("worktree", "list", "--porcelain"), worktrees);
  return report;
}

function checkWorkspace(manager, runner, verify, validate) {
  const repo = workspaceFixture(manager, runner, verify);
  try {
    const bisect = !verify && manager === "pnpm";
    const args = ["--workspace=@shop/web", bisect ? "--base=HEAD^" : "--base=HEAD", "--timings", "--cache", "--record"];
    if (manager === "pnpm") args.push("--changed");
    if (runner !== "jest") args.push("--retry-workers=auto");
    if (bisect) {
      repo.git("commit", "--no-gpg-sign", "-qam", "Break cart totals");
      args.push("--bisect");
    }
    if (verify) args.push("--verify-fix");
    args.push("--", manager, "test");
    const report = compare(repo, args, validate, verify ? 0 : 1);
    assert.equal(report.runner, runner);
    assert.equal(report.workspace.path, "packages/web");
    if (runner !== "jest") assert.equal(report.stages.find(item => item.stage === "retry-1").workers, 1);
    const [test] = report.verification ?? report.failures;
    assert.equal(test.verdict, verify ? "verified-fix" : "branch-only");
    const history = JSON.parse(execFileSync(cli, ["history", "--json"], { cwd: repo.web }));
    assert.equal(history.runs.length, 1);
    const [saved] = history.runs;
    assert.equal(saved.recordedAt, report.recordedAt);
    assert.deepEqual(saved.summary, report.summary);
    if (verify) assert.equal(saved.verifiedFixes, 1);
    else assert.equal(saved.failures[0].file, "packages/web/cart.test.js");
    if (bisect) assert.equal(test.bisect.firstBad.sha, repo.git("rev-parse", "HEAD"));
    if (manager === "pnpm") {
      assert.equal(report.changed.mode, runner === "vitest" ? "related" : "full");
      assert.deepEqual(report.changed.testFiles, ["cart.test.js"]);
    }
    console.log(manager, runner, test.verdict, test.bisect?.status ?? "");
  } finally {
    repo.cleanup();
  }
}

try {
  const validate = install();
  const project = fixture("import { test, expect } from '@playwright/test'; test('total', () => expect(4).toBe(4));", "playwright");
  try {
    initialize(project, "playwright");
    project.write("math.test.js", "import { test, expect } from '@playwright/test'; test('total', () => expect(5).toBe(4));");
    const html = join(temp, "report.html");
    const json = join(temp, "report.json");
    const report = compare(project, ["--diagnose", "--html", html, "--save-json", json, "--", "npm", "test"], validate, 1);
    assert.equal(report.runner, "playwright");
    assert.equal(report.failures[0].verdict, "branch-only");
    assert.match(readFileSync(html, "utf8"), /Failure patterns/);
    assert.deepEqual(JSON.parse(readFileSync(json)), report);
    project.write("math.test.js", "import { test } from '@playwright/test'; test('total', () => {});");
    const green = compare(project, ["--previous", json], validate, 0);
    assert.equal(green.delta.branchOnly, -1);
    console.log("single package playwright doctor and regression");
  } finally {
    project.cleanup();
  }
  checkWorkspace("pnpm", "playwright", false, validate);
  checkWorkspace("npm", "playwright", true, validate);
  for (const runner of ["vitest", "jest"]) {
    const imports = runner === "vitest" ? "import { test, expect } from 'vitest';" : "";
    const repo = fixture(imports + "test('total', () => expect(4).toBe(4));", runner);
    try {
      initialize(repo, runner);
      const green = compare(repo, [], validate, 0);
      assert.equal(green.total, 1);
      assert.equal(green.base, null);
      const invalid = compare(repo, ["--retries=0"], validate, 2);
      assert.equal(invalid.diagnostics[0].code, "usage");
      console.log("single package", runner, "doctor, pass and invalid usage");
    } finally {
      repo.cleanup();
    }
    for (const manager of ["npm", "pnpm"]) {
      checkWorkspace(manager, runner, false, validate);
      checkWorkspace(manager, runner, true, validate);
    }
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
