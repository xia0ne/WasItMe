import assert from "node:assert/strict";
import { test } from "node:test";
import { parseJest } from "../src/jest.js";

const assertion = {
  fullName: "cart total",
  status: "failed",
  location: { line: 2, column: 3 },
  failureMessages: ["Error: expect(received).not.toBe(expected)\n    at Object.toBe (/repo/a.test.js:3:8)"],
  failureDetails: [{ matcherResult: { pass: true } }],
};
const suite = {
  name: "/repo/a.test.js",
  status: "failed",
  message: "  ● cart › total\n\n    expect(received).not.toBe(expected)",
  assertionResults: [assertion],
};

test("Jest distinguishes matcher results from thrown errors and mixed hook failures", () => {
  const result = parseJest({
    testResults: [{
      ...suite,
      assertionResults: [
        assertion,
        { ...assertion, fullName: "throw", failureDetails: [{}] },
        {
          ...assertion,
          fullName: "broken hook",
          failureMessages: [...assertion.failureMessages, "TypeError: cleanup"],
          failureDetails: [...assertion.failureDetails, {}],
        },
        { fullName: "skip", status: "pending" },
      ],
    }],
  }, "/repo");
  assert.deepEqual(result.problems, []);
  const [failed, thrown, mixed, skipped] = result.tests;
  assert.equal(failed.line, 2);
  assert.equal(failed.failureLine, 3);
  assert.equal(failed.assertionFailure, true);
  assert.ok(!thrown.assertionFailure && !mixed.assertionFailure);
  assert.equal(skipped.status, "skipped");
});

test("Jest isolates suite errors even when the suite includes failed assertions", () => {
  const result = parseJest({
    numRuntimeErrorTestSuites: 1,
    testResults: [
      suite,
      { ...suite, name: "/repo/b.test.js", message: suite.message + "\n  ● Test suite failed to run\n\n    cleanup" },
    ],
  }, "/repo");
  assert.deepEqual([...result.blockedFiles], ["b.test.js"]);
  assert.equal(result.globalProblem, false);
  assert.equal(result.diagnostics[0].code, "suite-error");
});

test("Jest interrupted or unaccounted runtime errors invalidate the whole comparison", () => {
  for (const fields of [{ wasInterrupted: true }, { numRuntimeErrorTestSuites: 1 }]) {
    const result = parseJest({ ...fields, testResults: [suite] }, "/repo");
    assert.ok(result.globalProblem);
  }
  assert.match(parseJest({}, "/repo").problems[0], /Invalid Jest report/);
});
