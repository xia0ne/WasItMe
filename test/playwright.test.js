import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cli, fixture } from "../scripts/fixture.js";
import { parsePlaywright } from "../src/playwright.js";

function run(repo, status, ...args) {
  const result = spawnSync(process.execPath, [cli, "--json", "--quiet", ...args], {
    cwd: repo.cwd, encoding: "utf8", timeout: 60000,
    env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: join(repo.cwd, "missing-browsers") },
  });
  assert.ifError(result.error);
  assert.equal(result.status, status, result.stderr + result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.exitCode, status);
  return report;
}

const imports = "import { test, expect } from '@playwright/test';\n";

test("Playwright locator polling counts vary across retries but assertion values still matter", () => {
  function failure(polls, value) {
    const message = `Error: expect(locator).toHaveText(expected) failed\nReceived: ${value}\n\nCall log:\n    ${polls} × locator resolved to <h1>Cart</h1>`;
    const result = { status: "failed", error: { message } };
    const spec = { title: "title", tests: [{ projectName: "", results: [result] }] };
    return parsePlaywright({
      config: { rootDir: process.cwd(), projects: [{ name: "" }] },
      suites: [{ title: "page.spec.js", file: "page.spec.js", specs: [spec] }],
    }, process.cwd()).tests[0].error;
  }
  assert.equal(failure(8, "Cart"), failure(9, "Cart"));
  assert.notEqual(failure(8, "8 × locator resolved to A"), failure(9, "9 × locator resolved to A"));
});

test("Playwright keeps projects separate, isolates output and replays one nested tagged case", (t) => {
  const repo = fixture("", "playwright");
  t.after(repo.cleanup);
  mkdirSync(join(repo.cwd, "spec"));
  repo.write("playwright.config.js", `export default {testDir: 'spec', retries: 2,
    projects: [{name: 'desktop'}, {name: 'mobile'}]};`);
  const file = "spec/cart [US].spec.js";
  const cart = imports + `test.describe('cart (US)', () => {
    test('tax + fee?', { tag: '@fast' }, ({}, info) => {
      expect(info.project.name).not.toBe('none');
    });
    test('tax + fee? extra', () => {});
  });`;
  repo.write(file, cart);
  repo.git("add", ".");
  repo.git("commit", "--no-gpg-sign", "-qm", "Two projects");
  repo.write(file, cart.replace("'none'", "'mobile'"));
  mkdirSync(join(repo.cwd, "test-results"));
  repo.write("test-results/keep", "original");
  const before = repo.git("status", "--porcelain");
  const report = run(repo, 1, "--changed", "--base=HEAD", "--retry-workers=auto", "--", "playwright", "test", "cart", "-g", "tax");
  assert.deepEqual(report.stages.map(stage => stage.workers), [undefined, 1, 1]);
  assert.equal(report.runner, "playwright");
  assert.equal(report.total, 4);
  assert.equal(report.changed.mode, "related");
  assert.deepEqual(report.changed.testFiles, [file]);
  assert.equal(report.failures.length, 1);
  const [failure] = report.failures;
  assert.equal(failure.name, "[mobile] cart (US) › tax + fee?");
  assert.equal(failure.verdict, "branch-only");
  assert.equal(failure.line, 3);
  assert.equal(failure.failureLine, 4);
  assert.equal(readFileSync(join(repo.cwd, "test-results/keep"), "utf8"), "original");
  assert.equal(repo.git("status", "--porcelain"), before);
  const [program, ...args] = failure.reproduce;
  const rerun = spawnSync(program, [...args, "--list"], { cwd: repo.cwd, encoding: "utf8", timeout: 30000 });
  assert.equal(rerun.status, 0, rerun.stderr + rerun.stdout);
  assert.match(rerun.stdout, /\[mobile\].*tax \+ fee\?/);
  assert.match(rerun.stdout, /Total: 1 test in 1 file/);
});

test("Playwright script inference verifies assertions and excludes runtime errors, skips and expected failures", (t) => {
  const repo = fixture(imports + "test('control', () => {});", "playwright");
  t.after(repo.cleanup);
  repo.write("value.js", "export const value = 1;");
  repo.git("add", "value.js");
  repo.git("commit", "--no-gpg-sign", "-qm", "Old value");
  repo.write("value.js", "export const value = 2;");
  repo.write("new.spec.js", imports + `import { value } from './value.js';
    test('fixed', () => expect(value).toBe(2));
    test('runtime', () => { if (value === 1) throw Error('missing API'); });
    test.skip('skipped', () => {});
    test.fail('known', () => { throw Error('expected'); });`);
  const report = run(repo, 2, "--verify-fix", "--base=HEAD", "--", "npm", "test", "--", "new.spec.js");
  assert.equal(report.runner, "playwright");
  assert.deepEqual(report.appliedTests, ["new.spec.js"]);
  assert.deepEqual(report.verification.map((row) => row.verdict), ["verified-fix", "unknown"]);
  assert.equal(report.verification[1].reasonCode, "base-unavailable");
});

test("Playwright recognizes retry passes, matching failures and empty change selection", (t) => {
  const source = imports + "test('legacy', () => expect(2).toBe(1));";
  const repo = fixture(source, "playwright");
  t.after(repo.cleanup);
  repo.write("readme.md", "unrelated");
  const empty = run(repo, 0, "--changed", "--runner=playwright");
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.changed.testFiles, []);
  repo.write("math.test.js", source + `import { existsSync, writeFileSync } from 'node:fs';
    test('cold', () => {
      if (existsSync('warm')) return;
      writeFileSync('warm', 'yes');
      throw Error('first attempt');
    });`);
  const report = run(repo, 1, "--runner=playwright");
  assert.deepEqual(report.failures.map((row) => row.verdict), ["also-on-base", "retry-passed"]);
});

test("Playwright rejects ambiguous projects and conflicting runner modes", (t) => {
  const repo = fixture("", "playwright");
  t.after(repo.cleanup);
  const project = { name: "same" };
  const config = { rootDir: repo.cwd, projects: [project, project] };
  assert.throws(() => parsePlaywright({ config, suites: [] }, repo.cwd), /unique names/);
  for (const flag of ["--reporter=html", "--ui", "-u", "--retries=2", "--only-changed", "--output=."]) {
    const report = run(repo, 2, "--", "playwright", "test", flag);
    assert.equal(report.diagnostics[0].code, "usage");
  }
});

test("a missing Playwright browser cannot establish a regression", (t) => {
  const repo = fixture(imports + "test('open', () => {});", "playwright");
  t.after(repo.cleanup);
  repo.write("math.test.js", imports + "test('open', async ({page}) => page.goto('about:blank'));");
  const report = run(repo, 2, "--runner=playwright");
  assert.equal(report.failures[0].verdict, "unknown");
  assert.equal(report.diagnostics[0].code, "suite-error");
  assert.match(report.diagnostics[0].message, /browserType\.launch/);
  assert.equal(report.base, null);
});
