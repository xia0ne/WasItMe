import assert from "node:assert/strict";
import test from "node:test";
import { parseVitest } from "../src/vitest.js";

const CWD = "/repo";

function assertion(overrides = {}) {
  return {
    ancestorTitles: [],
    fullName: "works",
    status: "passed",
    title: "works",
    failureMessages: [],
    meta: {},
    tags: [],
    ...overrides,
  };
}

function suite(name, assertions = [], overrides = {}) {
  return {
    assertionResults: assertions,
    startTime: 0,
    endTime: 1,
    status: "passed",
    message: "",
    name: `${CWD}/${name}`,
    ...overrides,
  };
}

function report(testResults, overrides = {}) {
  return { success: true, testResults, ...overrides };
}

test("maps Vitest 4/5 results and statuses", () => {
  const result = parseVitest(
    report(
      [
        suite("tests/a.test.js", [
          assertion({ fullName: "math adds", status: "passed" }),
          assertion({ fullName: "math skips", status: "skipped" }),
          assertion({ fullName: "math todo", status: "todo" }),
          assertion({ fullName: "math pending", status: "pending" }),
          assertion({ fullName: "math disabled", status: "disabled" }),
        ]),
        suite(
          "tests/sub/b.test.js",
          [
            assertion({
              fullName: "fails",
              status: "failed",
              failureMessages: ["Error: boom\n    at /repo/tests/sub/b.test.js:1:1"],
              benchmarks: [],
            }),
          ],
          { status: "failed" },
        ),
      ],
      { success: false },
    ),
    CWD,
  );

  assert.deepEqual(result, {
    tests: [
      { file: "tests/a.test.js", name: "math adds", status: "passed", error: "" },
      { file: "tests/a.test.js", name: "math skips", status: "skipped", error: "" },
      { file: "tests/a.test.js", name: "math todo", status: "skipped", error: "" },
      { file: "tests/a.test.js", name: "math pending", status: "skipped", error: "" },
      { file: "tests/a.test.js", name: "math disabled", status: "skipped", error: "" },
      {
        file: "tests/sub/b.test.js",
        name: "fails",
        status: "failed",
        error: "Error: boom",
        locationKind: "failure",
        line: 1,
        column: 1,
      },
    ],
    problems: [],
    diagnostics: [],
    blockedFiles: new Set(),
    globalProblem: false,
  });
});

test("keeps finite, nonnegative assertion durations in milliseconds", () => {
  const assertions = [0, 1.25, null, -1, Infinity, "1"].map((duration, index) =>
    assertion({ fullName: String(index), duration }),
  );
  const result = parseVitest(report([suite("tests/a.test.js", assertions)]), CWD);
  assert.deepEqual(
    result.tests.map((item) => item.durationMs),
    [0, 1.25, undefined, undefined, undefined, undefined],
  );
});

test("distinguishes test definitions from same-file failure frames", () => {
  const message = [
    "Error: boom",
    "    at /elsewhere/tests/my file.test.ts:1:1",
    "    at /repo/src/helper.ts:7:11",
    "    at run (file:///repo/tests/my%20file.test.ts:42:8)",
    "    at /repo/tests/my file.test.ts:50:3",
  ].join("\n");
  const tests = [
    assertion({
      fullName: "defined",
      status: "failed",
      location: { line: 40, column: 2 },
      failureMessages: [message],
    }),
    assertion({
      fullName: "fallback",
      status: "failed",
      location: { line: 0, column: 3 },
      failureMessages: [message],
    }),
  ];
  const file = "tests/my file.test.ts";
  const result = parseVitest(report([suite(file, tests)]), CWD);
  assert.deepEqual(result.tests, [
    {
      file,
      name: "defined",
      status: "failed",
      error: "Error: boom",
      locationKind: "definition",
      line: 40,
      column: 2,
      failureLine: 42,
    },
    {
      file,
      name: "fallback",
      status: "failed",
      error: "Error: boom",
      locationKind: "failure",
      line: 42,
      column: 8,
    },
  ]);
});

test("ignores unrelated, malformed and secondary error locations", () => {
  const failed = assertion({
    status: "failed",
    location: { line: "3" },
    failureMessages: [
      [
        "Error: see /repo/a.test.ts:1:3",
        "    at /other/a.test.ts:2:5",
        "    at file:///repo/%zz:5:2",
        "    at /repo/a.test.ts:0:2",
      ].join("\n"),
      "Error: second\n    at /repo/a.test.ts:9:3",
    ],
  });
  const result = parseVitest(report([suite("a.test.ts", [failed])]), CWD);
  assert.equal(result.tests[0].line, undefined);
  assert.equal(result.tests[0].error, "Error: see a.test.ts:1:3");
  assert.deepEqual(result.problems, []);
});

test("keeps the first meaningful error and diff, stripping ANSI, stacks and cwd paths", () => {
  const colored = [
    "\u001b[31mAssertionError: expected 'old' to be 'new'\u001b[39m",
    "",
    '\u001b[32mExpected: "new"\u001b[39m',
    '\u001b[31mReceived: "old"\u001b[39m',
    "- old",
    "+ new",
    "",
    "    at /repo/tests/a.test.js:12:5",
    "    at file:///repo/node_modules/vitest/dist/index.js:1:1",
  ].join("\n");
  const result = parseVitest(
    report(
      [
        suite(
          "tests/a.test.js",
          [
            assertion({
              fullName: "shows diff",
              status: "failed",
              failureMessages: ["", "   \n    at /repo/a.js:1:1", colored, "Error: second"],
            }),
            assertion({
              fullName: "has path in message",
              status: "failed",
              failureMessages: [
                "Error: boom in /repo/tests/a.test.js:3:4\n    at /repo/tests/a.test.js:3:4",
              ],
            }),
          ],
          { status: "failed" },
        ),
      ],
      { success: false },
    ),
    CWD,
  );

  assert.equal(
    result.tests[0].error,
    [
      "AssertionError: expected 'old' to be 'new'",
      "",
      'Expected: "new"',
      'Received: "old"',
      "- old",
      "+ new",
    ].join("\n"),
  );
  assert.equal(result.tests[1].error, "Error: boom in tests/a.test.js:3:4");
  assert.deepEqual(result.problems, []);
});

test("reports suite load, beforeAll and afterAll failures as problems", () => {
  const result = parseVitest(
    report(
      [
        suite("tests/load.test.js", [], {
          status: "failed",
          message: "cannot load suite\n    at /repo/tests/load.test.js:1:1",
        }),
        suite(
          "tests/beforeall.test.js",
          [assertion({ fullName: "never runs", status: "skipped" })],
          {
            status: "failed",
            message: "",
          },
        ),
        suite("tests/afterall.test.js", [assertion({ fullName: "passes", status: "passed" })], {
          status: "failed",
          message: "after all exploded",
        }),
      ],
      { success: false },
    ),
    CWD,
  );

  assert.deepEqual(
    result.tests.map((t) => [t.file, t.name, t.status]),
    [
      ["tests/beforeall.test.js", "never runs", "skipped"],
      ["tests/afterall.test.js", "passes", "passed"],
    ],
  );
  assert.deepEqual(result.problems, [
    "Suite failed: tests/load.test.js: cannot load suite",
    "Suite failed: tests/beforeall.test.js",
    "Suite failed: tests/afterall.test.js: after all exploded",
  ]);
  assert.deepEqual(
    result.blockedFiles,
    new Set(["tests/load.test.js", "tests/beforeall.test.js", "tests/afterall.test.js"]),
  );
  assert.equal(result.globalProblem, false);
});

test("isolates suite errors even when the file also contains a failed assertion", () => {
  const failed = assertion({ status: "failed", failureMessages: ["Error: boom"] });
  const result = parseVitest(
    report(
      [
        suite("broken.test.js", [failed], { status: "failed", message: "cleanup failed" }),
        suite("valid.test.js", [failed], { status: "failed" }),
      ],
      { success: false },
    ),
    CWD,
  );
  assert.deepEqual(result.problems, ["Suite failed: broken.test.js: cleanup failed"]);
  assert.deepEqual(result.blockedFiles, new Set(["broken.test.js"]));
  assert.equal(result.globalProblem, false);
});

test("reports unhandled errors and failed runs with no failed test", () => {
  const result = parseVitest(
    report([suite("tests/a.test.js", [assertion({ fullName: "passes", status: "passed" })])], {
      success: false,
      unhandledErrors: [
        {
          message: "unhandled rejection boom",
          stack: "Error: unhandled rejection boom\n    at /repo/a.js:1:1",
        },
        "raw failure at /repo/tests/a.test.js",
      ],
    }),
    CWD,
  );

  assert.deepEqual(result.problems, [
    "Unhandled error: Error: unhandled rejection boom",
    "Unhandled error: raw failure at tests/a.test.js",
  ]);
  assert.equal(result.globalProblem, true);

  assert.deepEqual(parseVitest(report([], { success: false }), CWD), {
    tests: [],
    problems: ["Vitest reported failure without a failed test"],
    diagnostics: [{
      code: "runner-error",
      message: "Vitest reported failure without a failed test",
      file: undefined,
    }],
    blockedFiles: new Set(),
    globalProblem: true,
  });
  assert.deepEqual(parseVitest(report([], { success: true }), CWD), {
    tests: [],
    problems: [],
    diagnostics: [],
    blockedFiles: new Set(),
    globalProblem: false,
  });
});

test("reports invalid reports and entries without throwing", () => {
  assert.match(parseVitest(null, CWD).problems[0], /Invalid Vitest report/);
  assert.match(parseVitest({}, CWD).problems[0], /testResults/);
  assert.match(parseVitest({ testResults: "bad" }, CWD).problems[0], /testResults/);
  assert.equal(parseVitest(report([null]), CWD).globalProblem, true);

  const result = parseVitest(
    report([
      { name: "/repo/tests/b.test.js" },
      suite("tests/a.test.js", [
        null,
        assertion({ fullName: "unknown status", status: "mystery" }),
        assertion({ fullName: "valid", status: "passed" }),
      ]),
    ]),
    CWD,
  );
  assert.deepEqual(result.tests, [
    { file: "tests/a.test.js", name: "valid", status: "passed", error: "" },
  ]);
  assert.equal(result.problems.length, 3);
  assert.deepEqual(result.blockedFiles, new Set(["tests/a.test.js", "tests/b.test.js"]));
  assert.equal(result.globalProblem, false);
});

test("flags duplicate names in one file or across projects, not across files", () => {
  const result = parseVitest(
    report(
      [
        suite("tests/a.test.js", [
          assertion({ fullName: "same name", status: "passed" }),
          assertion({ fullName: "same name", status: "failed", failureMessages: ["Error: boom"] }),
        ]),
        suite("tests/b.test.js", [assertion({ fullName: "same name", status: "passed" })]),
        suite("tests/shared.test.js", [
          assertion({ fullName: "project shared", status: "passed" }),
        ]),
        suite("tests/shared.test.js", [
          assertion({ fullName: "project shared", status: "passed" }),
        ]),
      ],
      { success: false },
    ),
    CWD,
  );

  assert.equal(result.tests.length, 5);
  assert.equal(result.globalProblem, false);
  assert.equal(result.blockedFiles.size, 0);
  assert.deepEqual(result.problems, [
    "Duplicate test name in tests/a.test.js: same name",
    "Duplicate test name in tests/shared.test.js: project shared",
  ]);
});

test("normalizes Windows file paths and strips the cwd from messages", () => {
  const cwd = "C:\\repo";
  const result = parseVitest(
    {
      success: false,
      testResults: [
        {
          assertionResults: [
            assertion({
              fullName: "windows",
              status: "failed",
              failureMessages: [
                "Error: boom in C:\\repo\\tests\\a.test.js:2:1\n    at C:\\repo\\tests\\a.test.js:2:1",
              ],
            }),
          ],
          startTime: 0,
          endTime: 1,
          status: "failed",
          message: "",
          name: "C:\\repo\\tests\\a.test.js",
        },
      ],
    },
    cwd,
  );

  assert.deepEqual(result.tests, [
    {
      file: "tests/a.test.js",
      name: "windows",
      status: "failed",
      error: "Error: boom in tests/a.test.js:2:1",
      locationKind: "failure",
      line: 2,
      column: 1,
    },
  ]);
  assert.deepEqual(result.problems, []);
});
