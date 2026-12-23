import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { cli, fixture } from "../scripts/fixture.js";
import { agentReport } from "../src/agent.js";

function run(cwd, expected, ...args) {
  const result = spawnSync(process.execPath, [cli, "--agent", ...args], { cwd, encoding: "utf8" });
  assert.equal(result.status, expected, result.stderr + result.stdout);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.trim().split("\n").length, 1);
  const output = JSON.parse(result.stdout);
  assert.equal(output.exitCode, expected);
  return output;
}

const source = n => "import { expect, test } from 'vitest';\n" +
  "test('regression', () => expect(" + n + ").toBe(1));\n" +
  "test('existing', () => expect(2).toBe(1));";

test("agent output preserves policy, filtered counts and the full v1 artifact", t => {
  const repo = fixture(source(1));
  t.after(repo.cleanup);
  repo.write("math.test.js", source(2));
  const path = join(repo.cwd, "full.json");
  const result = run(repo.cwd, 0, "--base=HEAD", "--only=branch-only", "--fail-on=unknown", "--save-json", path);
  assert.equal(result.failed, 2);
  assert.equal(result.existing, 1);
  assert.equal(result.branchOnly, 1);
  assert.deepEqual(result.only, ["branch-only"]);
  assert.deepEqual(result.suggestedFocus, ["math.test.js:2"]);
  assert.deepEqual(result.cases, [{ file: "math.test.js", name: "regression", line: 2, verdict: "branch-only" }]);
  const full = JSON.parse(readFileSync(path));
  assert.equal(full.failures[0].runs.base[0].status, "passed");
  assert.deepEqual(JSON.parse(JSON.stringify(agentReport(full))), result);
});

test("agent reports usage errors as compact JSON", () => {
  for (const flag of ["--markdown", "--github", "--interactive", "--retries=0", "--invalid"]) {
    assert.equal(run(process.cwd(), 2, flag).diagnostics[0].code, "usage");
  }
});

test("compact output prioritizes regressions and shows omissions without exposing attempt logs", () => {
  const existing = { verdict: "also-on-base", file: "old.js", name: "x".repeat(500), error: "raw error" };
  const failures = Array(20).fill(existing).concat({ verdict: "branch-only", file: "new.js", name: "new" });
  const result = agentReport({
    failures, summary: { total: 21, failed: 21, branchOnly: 1, alsoOnBase: 20 },
    diagnostics: Array(7).fill({ code: "suite-error", message: "x".repeat(500) }),
  });
  assert.equal(result.cases.length, 10);
  assert.equal(result.omittedCases, 11);
  assert.equal(result.omittedDiagnostics, 2);
  assert.equal(result.cases[0].file, "new.js");
  assert.equal(result.cases[1].name.length, 240);
  assert.equal(result.diagnostics[0].message.length, 240);
  assert.ok(!JSON.stringify(result).includes("raw error"));
});
