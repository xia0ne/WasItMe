import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { manageCache } from "../src/cache.js";
import { test } from "node:test";
import Ajv from "ajv/dist/2020.js";
import schema from "../docs/report.schema.json" with { type: "json" };
import { cli, fixture } from "../scripts/fixture.js";
import { workspaceFixture } from "../scripts/workspace-fixture.js";
import { render } from "../src/report.js";

const validate = new Ajv().compile(schema);
const tests = `import { test, expect } from 'vitest';
import value from './value.js';
test('total', () => expect(value).toBe(0));`;

function commit(repo, subject) {
  repo.git("add", ".");
  repo.git("commit", "--allow-empty", "--no-gpg-sign", "-qm", subject);
  return repo.git("rev-parse", "HEAD");
}

function setup(t, source = tests) {
  const repo = fixture(source);
  t.after(repo.cleanup);
  repo.write("value.js", "export default 0");
  repo.base = commit(repo, "Good baseline");
  return repo;
}

function compare(repo, exit, ...flags) {
  const before = repo.git("worktree", "list", "--porcelain");
  const status = repo.git("status", "--porcelain");
  const changes = repo.git("diff", "HEAD");
  const result = spawnSync(process.execPath, [cli, "--json", "--bisect", "--base", repo.base, ...flags], {
    cwd: repo.cwd, encoding: "utf8", timeout: 90000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, exit, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.ok(validate(report), JSON.stringify(validate.errors));
  assert.equal(report.exitCode, exit);
  assert.equal(repo.git("worktree", "list", "--porcelain"), before);
  assert.equal(repo.git("status", "--porcelain"), status);
  assert.equal(repo.git("diff", "HEAD"), changes);
  return report;
}

test("bisect shares probes, locates each regression and separates uncommitted edits", (t) => {
  const repo = setup(t, tests + `
    import { second, local } from './value.js';
    test('second', () => expect(second).toBe(false));
    test('local', () => expect(local).toBe(false));
    test('legacy', () => expect(1).toBe(2));`);
  const source = (i, local = false) =>
    "export default " + Number(i >= 5) + "; export const second = " + (i >= 6) + ", local = " + local;
  const commits = [];
  for (let i = 0; i <= 8; i++) {
    repo.write("value.js", source(i));
    commits.push(commit(repo, "Change <price> " + i));
  }
  repo.base = commits[0];
  repo.write("value.js", source(8, true));
  repo.write("notes", "staged");
  repo.git("add", "notes");
  repo.write("notes", "unstaged");
  const report = compare(repo, 1, "--timings");
  const byName = Object.fromEntries(report.failures.map((item) => [item.name, item.bisect]));
  assert.equal(byName.total.firstBad.sha, commits[5]);
  assert.equal(byName.total.firstBad.author, "WasItMe Fixture");
  assert.equal(byName.total.lastGood, commits[4]);
  assert.equal(byName.second.firstBad.sha, commits[6]);
  assert.equal(byName.second.lastGood, commits[5]);
  assert.equal(byName.local.status, "working-tree");
  assert.equal(byName.local.lastGood, commits[8]);
  assert.equal(byName.legacy, undefined);
  assert.deepEqual(report.bisect, { head: commits[8], commitCount: 8, checkedCommits: 4 });
  assert.equal(report.stages.filter(({ stage }) => stage.startsWith("bisect-")).length, 8);
  assert.match(render(report, false, { quiet: true }), /First bad  [0-9a-f]{8}/);
  assert.match(render(report, true), /Change &lt;price&gt; 5/);
  assert.equal(repo.git("diff", "--cached", "--name-only"), "notes");
});

test("an incompatible midpoint leaves a bounded range and never names an untested commit", (t) => {
  const repo = setup(t);
  const manifest = readFileSync(join(repo.cwd, "package.json"));
  repo.write("package.json", '{"type":"module","version":"2.0.0"}');
  const skipped = commit(repo, "Temporarily change installation");
  repo.write("package.json", manifest);
  repo.write("value.js", "export default 1");
  const head = commit(repo, "Restore dependencies");
  const report = compare(repo, 2);
  const result = report.failures[0].bisect;
  assert.equal(report.failures[0].verdict, "branch-only");
  assert.equal(report.diagnostics[0].code, "bisect-inconclusive");
  assert.equal(result.lastGood, repo.base);
  assert.equal(result.knownBad, head);
  assert.equal(result.firstBad, undefined);
  assert.equal(result.probes[1].sha, skipped);
  assert.match(result.probes[1].reason, /package.json differs/);
});

test("an unstable midpoint cannot establish a boundary", (t) => {
  const repo = setup(t);
  repo.write("value.js", `import fs from 'node:fs';
    export default fs.existsSync('visited') ? 1 : 0;
    fs.writeFileSync('visited', '');`);
  commit(repo, "Unstable");
  repo.write("value.js", "export default 1");
  commit(repo, "Stable failure");
  const result = compare(repo, 2).failures[0].bisect;
  assert.equal(result.status, "inconclusive");
  assert.equal(result.probes.at(-1).status, "unstable");
});

test("shared probes expose a recurring failure and can bypass a missing test", (t) => {
  const source = tests + `
    import { other } from './value.js';
    test('other', () => expect(other).toBe(false));`;
  const repo = setup(t, source);
  const commits = [];
  for (let i = 0; i <= 6; i++) {
    repo.write("math.test.js", i === 3 ? tests : source);
    repo.write("value.js", "export default " + Number(i === 2 || i === 6) + "; export const other = " + (i >= 2));
    commits.push(commit(repo, "State " + i));
  }
  repo.base = commits[0];
  const report = compare(repo, 2, "--fail-on=unknown");
  const recurring = report.failures.find((test) => test.name === "total").bisect;
  assert.equal(recurring.status, "inconclusive");
  assert.equal(recurring.firstBad, undefined);
  assert.match(recurring.reason, /passing revision after a failing/);
  const other = report.failures.find((test) => test.name === "other").bisect;
  assert.equal(other.firstBad.sha, commits[2]);
  assert.equal(other.probes[1].status, "skipped");
});

test("a Jest workspace can apply a new regression test to the whole history", (t) => {
  const repo = workspaceFixture("pnpm", "jest");
  t.after(repo.cleanup);
  const file = "packages/web/cart.test.js";
  const source = readFileSync(join(repo.cwd, file));
  repo.git("rm", file);
  repo.git("commit", "--no-gpg-sign", "-qm", "Before adding the test");
  repo.base = repo.git("rev-parse", "HEAD");
  const bad = commit(repo, "Break core");
  repo.write(file, source);
  repo.write("node_modules/shared", "verified");
  t.after(() => manageCache(tmpdir(), repo.cwd, "clear"));
  const report = compare(repo, 1, "--workspace=@shop/web", "--runner=jest", "--apply-tests-to-base",
    "--cache", "--retry-workers=2");
  assert.deepEqual(report.cache, { reusedFiles: 1, copiedFiles: 1 });
  assert.ok(report.stages.filter(s => s.stage.startsWith("bisect-")).every(s => s.workers === 1));
  assert.equal(report.failures[0].bisect.firstBad.sha, bad);
  assert.deepEqual(report.appliedTests, ["cart.test.js"]);
});

test("bisect rejects verification before launch and skips history for a clean run", (t) => {
  const repo = setup(t);
  assert.deepEqual(compare(repo, 2, "--verify-fix").stages, []);
  assert.equal(compare(repo, 0).bisect, undefined);
});
