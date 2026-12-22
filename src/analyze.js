import { join } from "node:path";
import { existsSync } from "node:fs";
import { applyTestFile, baselineInfo, testChanges, withCheckout } from "./git.js";
import { reproduce, run } from "./run.js";

const key = (test) => JSON.stringify([test.file, test.name]);
const files = (failures) => [...new Set(failures.map((t) => t.file))];

function index(tests) {
  const byName = new Map();
  for (const test of tests) {
    const id = key(test);
    byName.set(id, byName.has(id) ? null : test);
  }
  return byName;
}

function attempt(test) {
  return {
    status: test?.status ?? "missing",
    error: test?.error || null,
    durationMs: test?.durationMs ?? null,
  };
}

function inconclusive(test, code, reason) {
  test.reasonCode = code;
  test.reason = reason;
}

function comparable(selected, result, stage, record) {
  const matches = index(result.tests);
  return selected.filter((test) => {
    const match = matches.get(key(test));
    if (result.globalProblem) {
      inconclusive(test, "run-error", "Incomplete run during " + stage);
    } else if (result.blockedFiles.has(test.file)) {
      inconclusive(test, "suite-error", "Suite error during " + stage);
    } else if (match === null) {
      inconclusive(test, "duplicate-name", "Duplicate test name during " + stage);
    } else {
      return record ? record(test, match) : true;
    }
    return false;
  });
}

function checkRetry(test, match) {
  const retry = attempt(match);
  test.runs.current.push(retry);
  test.retries.push(retry.status);
  if (retry.status === "passed") test.verdict = "retry-passed";
  else if (!match) inconclusive(test, "retry-missing", "Missing on retry");
  else if (match.status === "skipped") inconclusive(test, "retry-skipped", "Skipped on retry");
  else if (match.error !== test.error) {
    inconclusive(test, "retry-changed", "Different failure on retry");
  } else return true;
  return false;
}

function recordBaseline(test, match) {
  const observation = attempt(match);
  test.runs.base.push(observation);
  test.baseStatus ??= observation.status;
  if (!match) inconclusive(test, "base-missing", "Missing on baseline");
  else if (match.status === "skipped") inconclusive(test, "base-skipped", "Skipped on baseline");
  else return true;
  return false;
}

function checkBaseline(test) {
  const [first, ...rest] = test.runs.base;
  if (rest.some((run) => run.status !== first.status || run.error !== first.error)) {
    inconclusive(test, "base-unstable", "Inconsistent results on baseline");
  } else if (first.status === "passed") {
    test.verdict = "branch-only";
  } else if (!test.error || !first.error) {
    inconclusive(test, "missing-error", "Missing failure message");
  } else if (first.error === test.error) {
    test.verdict = "also-on-base";
  } else {
    inconclusive(test, "base-changed", "Different failure on baseline");
    test.baseError = first.error;
  }
}

function annotateChanges(report) {
  let changes;
  try {
    changes = testChanges(report.base, report.failures);
  } catch (error) {
    // Git metadata is optional. The comparison still uses the original file and test name.
    report.changeWarning = "Test file changes unavailable: " + error.message;
    return;
  }
  for (const test of report.failures) {
    const change = changes.get(test.file);
    if (!change) continue;
    test.fileChange = change.status;
    test.previousFile = change.previousFile;
    test.changedLines = [test.line, test.failureLine].filter((line) =>
      change.changedLines.some(([start, end]) => line >= start && line <= end),
    );
  }
}

function applyTests(dir, pending, report) {
  const applied = new Set();
  for (const file of files(pending)) {
    try {
      applyTestFile(dir, file);
      applied.add(file);
    } catch (error) {
      report.diagnostics.push({
        code: "apply-tests", stage: "checkout", file, message: error.message,
      });
    }
  }
  report.appliedTests = [...applied];
  return pending.filter((test) => {
    if (applied.has(test.file)) return true;
    inconclusive(test, "apply-tests", "Could not apply test file to baseline");
    return false;
  });
}

function onBaseline(dir, test) {
  if (existsSync(join(dir, test.file))) return true;
  test.baseStatus = "missing";
  inconclusive(test, "base-missing", "Missing on baseline");
  return false;
}

export function emptyReport() {
  return {
    schemaVersion: 1,
    total: 0,
    base: null,
    failures: [],
    problems: [],
    diagnostics: [],
    stages: [],
    durationMs: 0,
  };
}

export async function analyze(command, options, tmp, log) {
  const started = performance.now();
  const cwd = process.cwd();
  const { retries, baseRetries = 0 } = options;
  const report = emptyReport();
  if (options.applyTestsToBase) report.appliedTests = [];
  let operation = "initial";
  async function collect(dir, stage, selected = []) {
    const start = performance.now();
    const previous = operation;
    operation = stage;
    try {
      const output = join(tmp, stage + ".json");
      const result = await run(command, dir, output, files(selected), options.timeout);
      operation = previous;
      for (const problem of result.diagnostics) {
        report.diagnostics.push({ ...problem, stage });
      }
      return result;
    } finally {
      report.stages.push({ stage, durationMs: Math.round(performance.now() - start) });
    }
  }

  try {
    log("Running tests…");
    const first = await collect(cwd, "initial");
    report.total = first.tests.length;
    report.failures = first.tests
      .filter((t) => t.status === "failed")
      .map((t) => ({
        file: t.file,
        name: t.name,
        line: t.line,
        column: t.column,
        locationKind: t.locationKind,
        failureLine: t.failureLine,
        reproduce: reproduce(command, t),
        error: t.error,
        verdict: "unknown",
        retries: [],
        baseStatus: null,
        runs: { current: [attempt(t)], base: [] },
      }));
    if (!report.failures.length) return report;
    let pending = comparable(report.failures, first, "initial");
    for (let i = 1; i <= retries && pending.length; i++) {
      log("Retry " + i + ": " + pending.length + " failing test(s)…");
      const stage = "retry-" + i;
      const retry = await collect(cwd, stage, pending);
      pending = comparable(pending, retry, stage, checkRetry);
    }
    if (!pending.length) return report;

    operation = "base-resolution";
    const base = baselineInfo(options.base);
    report.base = base.sha;
    report.baseRef = base.ref;
    report.baseMode = options.base ? "exact" : "merge-base";
    annotateChanges(report);
    log("Comparing " + pending.length + " test(s) against " + report.base.slice(0, 8) + "…");
    operation = "checkout";
    await withCheckout(report.base, join(tmp, "base"), async (dir) => {
      pending = report.appliedTests
        ? applyTests(dir, pending, report)
        : pending.filter((test) => onBaseline(dir, test));
      for (let i = 0; i <= baseRetries && pending.length; i++) {
        if (i) log("Baseline retry " + i + ": " + pending.length + " test(s)…");
        const stage = i ? "baseline-" + i : "baseline";
        const result = await collect(dir, stage, pending);
        pending = comparable(pending, result, stage, recordBaseline);
      }
      // A later run can invalidate an apparent pass or matching failure.
      for (const test of pending) checkBaseline(test);
    });
  } catch (error) {
    const gitOperation = operation === "base-resolution" || operation === "checkout";
    const code = error.diagnosticCode ?? (gitOperation ? operation : "runner-error");
    report.diagnostics.push({ code, stage: operation, message: error.message });
    for (const test of report.failures) {
      if (test.verdict === "unknown" && !test.reasonCode) {
        inconclusive(test, "comparison-error", "Comparison interrupted");
      }
    }
  } finally {
    report.problems = report.diagnostics.map(({ stage, message }) =>
      stage.startsWith("retry-") || stage.startsWith("baseline") ? stage + ": " + message : message,
    );
    report.durationMs = Math.round(performance.now() - started);
  }
  return report;
}
