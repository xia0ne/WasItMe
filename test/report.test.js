import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { render } from "../src/report.js";

const failure = {
  file: "cart.test.ts",
  line: 12,
  locationKind: "definition",
  failureLine: 15,
  fileChange: "modified",
  changedLines: [15],
  name: "cart total",
  verdict: "branch-only",
  error: "AssertionError: wrong sum\nExpected: 12\nReceived: 7\nextra detail",
  runs: {
    current: [{ status: "failed", durationMs: 5 }, { status: "failed", durationMs: 3 }],
    base: [{ status: "passed", durationMs: 2 }],
  },
  reproduce: ["vitest", "run", "./cart.test.ts:12", "-t", "^cart total$"],
};

const report = {
  total: 10,
  failures: [failure],
  problems: [],
  durationMs: 1234,
  base: "0123456789abcdef",
  baseRef: "origin/main",
  baseMode: "merge-base",
  stages: [{ stage: "initial", durationMs: 200 }],
};

test("terminal output shows changed lines, attempts and actionable error detail", () => {
  const output = render(report, false, { noColor: true });
  assert.match(output, /1 failed \/ 10 tests · 1\.23s/);
  assert.match(output, /Merge base with origin\/main @ 01234567/);
  assert.match(output, /cart\.test\.ts:12 \(failure at line 15\)/);
  assert.match(output, /Failure line changed/);
  assert.match(output, /Current  failed → failed    Base  passed/);
  assert.match(output, /Expected: 12\n    Received: 7/);
  assert.match(output, /Rerun  vitest run .\/cart\.test\.ts:12 -t '\^cart total\$'/);
  assert.doesNotMatch(output, /extra detail|Stage timings|\x1b/);
});

test("--timings works with quiet terminal and Markdown without expanding errors", () => {
  const output = render(report, false, { quiet: true, timings: true });
  assert.match(output, /initial  200ms/);
  assert.doesNotMatch(output, /extra detail|AssertionError/);
  assert.match(render(report, true, { timings: true }), /- <code>initial<\/code>  200ms/);
  assert.doesNotMatch(render(report, true), /Stage timings/);
});

test("verbose output includes stage and attempt timings plus changed errors", () => {
  const testCase = {
    ...failure,
    verdict: "unknown",
    reason: "Different failure on baseline",
    runs: { ...failure.runs, base: [{ status: "failed", error: "older error" }] },
  };
  const output = render({ ...report, failures: [testCase] }, false, { verbose: true });
  assert.match(output, /initial  200ms/);
  assert.match(output, /failed \(5ms\) → failed \(3ms\)/);
  assert.match(output, /extra detail/);
  assert.match(output, /Base attempt 1\n    older error/);
});

test("narrow terminals stack details and keep the rerun command intact", () => {
  const output = render(report, false, { width: 32 });
  assert.match(output, /cart total\n    cart\.test\.ts:12/);
  assert.match(output, /failed → failed\n    Base  passed/);
  assert.match(output, /Rerun\n    vitest run .\/cart\.test\.ts:12 -t '\^cart total\$'/);
});

test("copying a rerun command into a POSIX shell preserves every argument", () => {
  const args = ["./owner's cart.js:1", "-t", "^a & b; (x) $(echo bad) | \"tax\"$", "", "a\\b"];
  const reproduce = ["node", "-e", "console.log(JSON.stringify(process.argv.slice(1)))", "--", ...args];
  const output = render({ ...report, failures: [{ ...failure, reproduce }] }, false, { width: 500 });
  const command = output.split("Rerun  ")[1];
  assert.deepEqual(JSON.parse(execFileSync("sh", ["-c", command], { encoding: "utf8" })), args);
});

test("Markdown escapes user text, includes change context and omits local diagnostics", () => {
  const testCase = {
    ...failure,
    fileChange: "renamed",
    previousFile: "<old>.ts",
    name: "total | <script> & \x60code\x60\n\x1b[31mred",
    changedLines: [],
  };
  const output = render({ ...report, failures: [testCase], problems: ["private log"] }, true);
  assert.match(output, /### WasItMe/);
  assert.match(output, /&#124; &lt;script&gt; &amp; &#96;code&#96; red/);
  assert.match(output, /Renamed from &lt;old&gt;\.ts/);
  assert.match(output, /Analysis incomplete/);
  assert.doesNotMatch(output, /private log|AssertionError|vitest run|\x1b/);
});

test("a filtered view cannot turn hidden failures into a clean run", () => {
  const output = render({ ...report, failures: [], totalFailures: 1, only: ["unknown"] });
  assert.match(output, /Showing 0 of 1 · unknown/);
  assert.doesNotMatch(output, /No failed tests/);
});
