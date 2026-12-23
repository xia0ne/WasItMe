import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cli, fixture } from "../scripts/fixture.js";
import { workspaceFixture } from "../scripts/workspace-fixture.js";

function run(repo, exit, ...args) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: repo.cwd, encoding: "utf8", timeout: 60000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, exit, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.exitCode, exit);
  return report;
}

function history(repo, view, ...args) {
  const report = run(repo, 0, "history", ...args, "--json");
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.view, view);
  return report;
}

test("recording keeps the unfiltered regression and its first bad commit without raw errors", (t) => {
  const source = `import { test } from 'vitest';
    test('cart', () => {});
    test('legacy', () => { throw Error('private failure text'); });`;
  const repo = fixture(source);
  t.after(repo.cleanup);
  const base = repo.git("rev-parse", "HEAD");
  repo.write("math.test.js", source.replace("() => {}", "() => { throw Error('broken cart'); }"));
  repo.git("commit", "--no-gpg-sign", "-qam", "Break cart");
  const head = repo.git("rev-parse", "HEAD");
  const recorded = run(repo, 1, "--record", "--json", "--bisect", "--only=also-on-base");
  assert.deepEqual(recorded.failures.map((item) => item.name), ["legacy"]);
  assert.match(recorded.failures[0].error, /private failure text/);
  assert.equal(new Date(recorded.recordedAt).toISOString(), recorded.recordedAt);

  const { runs } = history(repo, "runs");
  assert.equal(runs.length, 1);
  assert.equal(runs[0].recordedAt, recorded.recordedAt);
  assert.equal(runs[0].exitCode, 1);
  assert.deepEqual(runs[0].summary, recorded.summary);
  assert.equal(runs[0].failures.length, 2);
  assert.doesNotMatch(JSON.stringify(runs), /private failure text|broken cart|reproduce/);
  const directory = join(repo.cwd, ".git", "wasitme-history-v1");
  for (const file of readdirSync(directory)) {
    assert.doesNotMatch(readFileSync(join(directory, file), "utf8"), /private failure text|broken cart|reproduce/);
  }
  const { regressions } = history(repo, "regressions", "--regressions");
  assert.equal(regressions.length, 1);
  const [item] = regressions;
  assert.equal(item.runner, "vitest");
  assert.equal(item.file, "math.test.js");
  assert.equal(item.name, "cart");
  assert.equal(item.base, base);
  assert.equal(item.head, head);
  assert.equal(item.firstBad, head);
  assert.equal(repo.git("status", "--porcelain"), "");
});

test("flaky history requires retry passes in separate runs of the same file and test", (t) => {
  const source = `import { test } from 'vitest';
    import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
    test('cold cache', () => {
      const flag = new URL(import.meta.url + '.flag');
      if (existsSync(flag)) return unlinkSync(flag);
      writeFileSync(flag, 'warm');
      throw Error('first attempt');
    });`;
  const repo = fixture(source);
  t.after(repo.cleanup);
  repo.write("other.test.js", source);
  const first = run(repo, 1, "--record", "--json");
  assert.equal(first.summary.retryPassed, 2);
  assert.deepEqual(history(repo, "flaky", "--flaky").flaky, []);
  const second = run(repo, 1, "--record", "--json", "--", "vitest", "run", "math.test.js");
  // Limit the output after aggregating observations from both runs.
  const { flaky } = history(repo, "flaky", "--flaky", "--limit=1");
  assert.equal(flaky.length, 1);
  assert.equal(flaky[0].runner, "vitest");
  assert.equal(flaky[0].file, "math.test.js");
  assert.equal(flaky[0].name, "cold cache");
  assert.equal(flaky[0].count, 2);
  const { runs } = history(repo, "runs");
  assert.deepEqual(runs.map((item) => item.recordedAt), [second.recordedAt, first.recordedAt]);
  assert.deepEqual(history(repo, "runs", "--limit", "1").runs, [runs[0]]);
  const { trend } = history(repo, "trend", "--trend");
  assert.deepEqual(trend.map(row => row.summary.retryPassed), [2, 1]);
  assert.deepEqual(history(repo, "trend", "--trend", "--limit=1").trend, [trend[1]]);
  assert.ok(trend.every(row => !("failures" in row)));
  run(repo, 2, "history", "clear", "--trend", "--json");
});

test("history is opt-in and only a valid clear removes the current repository's records", (t) => {
  const source = "import { test } from 'vitest'; test('green', () => {});";
  const repo = fixture(source);
  const other = fixture(source);
  t.after(repo.cleanup);
  t.after(other.cleanup);
  assert.equal(run(repo, 0, "--json").recordedAt, undefined);
  assert.deepEqual(history(repo, "runs").runs, []);
  assert.equal(existsSync(join(repo.cwd, ".git", "wasitme-history-v1")), false);
  const saved = run(repo, 0, "--record", "--json");
  assert.deepEqual(history(other, "runs").runs, []);
  const independent = run(other, 0, "--record", "--json");
  for (const args of [["--limit=0"], ["--flaky", "--regressions"], ["clear", "--flaky"], ["clear", "--limit=1"]]) {
    run(repo, 2, "history", ...args, "--json");
  }
  assert.equal(history(repo, "runs").runs[0].recordedAt, saved.recordedAt);
  assert.equal(history(repo, "clear", "clear").cleared, 1);
  assert.deepEqual(history(repo, "runs").runs, []);
  assert.equal(history(repo, "clear", "clear").cleared, 0);
  assert.equal(history(other, "runs").runs[0].recordedAt, independent.recordedAt);
});

test("Jest workspace records use Git-root paths and follow the repository across worktrees", (t) => {
  const repo = workspaceFixture("pnpm", "jest");
  t.after(repo.cleanup);
  const recorded = run(repo, 0, "--record", "--json", "--runner=jest", "--workspace=@shop/web",
    "--base=HEAD", "--changed", "--fail-on=unknown");
  const [entry] = history({ cwd: repo.web }, "runs").runs;
  assert.equal(entry.recordedAt, recorded.recordedAt);
  assert.equal(entry.exitCode, 0);
  assert.equal(entry.changedMode, "full");
  assert.equal(entry.directory, "packages/web");
  const cwd = join(repo.cwd, "linked");
  repo.git("worktree", "add", "--quiet", "--detach", cwd, "HEAD");
  const [testCase] = history({ cwd }, "regressions", "--regressions").regressions;
  assert.equal(testCase.runner, "jest");
  assert.equal(testCase.file, "packages/web/cart.test.js");
  assert.equal(testCase.name, "cart total");
  assert.equal(history({ cwd }, "clear", "clear").cleared, 1);
  assert.deepEqual(history(repo, "runs").runs, []);
});

test("a history write failure preserves results and returns an operational error", (t) => {
  const repo = fixture("import { test } from 'vitest'; test('green', () => {});");
  t.after(repo.cleanup);
  symlinkSync(repo.cwd, join(repo.cwd, ".git", "wasitme-history-v1"));
  const report = run(repo, 2, "--record", "--json", "--only=unknown");
  assert.equal(report.summary.total, 1);
  assert.equal(report.diagnostics[0].code, "history-write");
  assert.equal(report.recordedAt, undefined);
  assert.equal(repo.git("status", "--porcelain"), "");
});
