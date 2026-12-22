import { join } from "node:path";
import { existsSync } from "node:fs";
import { applyTestFile, baselineInfo, testChanges, withCheckout } from "./git.js";
import { reproduce, run, selectRunner } from "./run.js";
import { selectWorkspace } from "./workspace.js";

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
    } else if (match?.retried) {
      if (record) record(test, match);
      test.verdict = "unknown";
      inconclusive(test, "runner-retry", "Runner retried this test during " + stage);
    } else {
      return record ? record(test, match) : true;
    }
    return false;
  });
}

function checkRetry(test, match) {
  const retry = attempt(match);
  const initial = test.runs.current[0];
  test.runs.current.push(retry);
  test.retries.push(retry.status);
  if (retry.status === "passed" && initial.status === "failed") {
    test.verdict = "retry-passed";
  } else if (!match) inconclusive(test, "retry-missing", "Missing on retry");
  else if (match.status === "skipped") inconclusive(test, "retry-skipped", "Skipped on retry");
  else if (match.status !== initial.status || match.error !== test.error) {
    const reason = initial.status === "passed" ? "Failed on retry" : "Different failure on retry";
    inconclusive(test, "retry-changed", reason);
  } else return true;
  return false;
}

function recordBaseline(test, match, verifyFix) {
  const observation = attempt(match);
  test.runs.base.push(observation);
  test.baseStatus ??= observation.status;
  if (!match) inconclusive(test, "base-missing", "Missing on baseline");
  else if (match.status === "skipped") inconclusive(test, "base-skipped", "Skipped on baseline");
  else if (verifyFix && match.status === "failed" && !match.assertionFailure) {
    inconclusive(test, "base-unavailable", "Baseline failure is not a clear assertion");
  } else return true;
  return false;
}

function checkBaseline(test) {
  const [first, ...rest] = test.runs.base;
  if (rest.some((run) => run.status !== first.status || run.error !== first.error)) {
    inconclusive(test, "base-unstable", "Inconsistent results on baseline");
  } else if (test.runs.current[0].status === "passed") {
    test.verdict = first.status === "passed" ? "not-reproduced" : "verified-fix";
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

function verification(test) {
  // Keep the initial failure's attribution intact for the v1 failures array.
  const result = { ...test };
  if (test.verdict === "branch-only") result.verdict = "introduced-failure";
  if (test.verdict === "also-on-base" || test.reasonCode === "base-changed") {
    result.verdict = "still-failing";
  }
  if (test.verdict === "retry-passed") {
    result.verdict = "unknown";
    inconclusive(result, "retry-changed", "Different result on retry");
  }
  return result;
}

function annotateChanges(report, tests, cwd) {
  let changes;
  try {
    changes = testChanges(report.base, tests, cwd);
  } catch (error) {
    // Git metadata is optional. The comparison still uses the original file and test name.
    report.changeWarning = "Test file changes unavailable: " + error.message;
    return;
  }
  for (const test of tests) {
    const change = changes.get(test.file);
    if (!change) continue;
    test.fileChange = change.status;
    test.previousFile = change.previousFile;
    test.changedLines = [test.line, test.failureLine].filter((line) =>
      change.changedLines.some(([start, end]) => line >= start && line <= end),
    );
  }
}

function applyTests(dir, pending, report, cwd) {
  const applied = new Set();
  for (const file of files(pending)) {
    try {
      applyTestFile(dir, file, report.runner, cwd);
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
  const { retries, baseRetries = 0, verifyFix } = options;
  const report = emptyReport();
  if (options.applyTestsToBase || verifyFix) report.appliedTests = [];
  let selected = [];
  let runner;
  let operation = "workspace";
  function measure(stage, action) {
    if (!options.timings) return action();
    const start = performance.now();
    try {
      return action();
    } finally {
      report.stages.push({ stage, durationMs: Math.round(performance.now() - start) });
    }
  }

  async function collect(dir, stage, targets = []) {
    const start = performance.now();
    const previous = operation;
    operation = stage;
    try {
      const output = join(tmp, stage + ".json");
      const result = await run(command, dir, output, files(targets), options.timeout, runner);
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
    const workspace = measure("workspace", () => selectWorkspace(options.workspace));
    if (workspace) report.workspace = workspace;
    const cwd = join(process.cwd(), workspace?.cwd ?? ".");
    operation = "initial";
    runner = selectRunner(command, options.runner, cwd);
    report.runner = runner.id;
    log("Running tests…");
    const first = await collect(cwd, "initial");
    report.total = first.tests.length;
    selected = first.tests
      .filter((t) => t.status === "failed" || (verifyFix && t.status === "passed"))
      .map((t) => ({
        file: t.file,
        name: t.name,
        line: t.line,
        column: t.column,
        locationKind: t.locationKind,
        failureLine: t.failureLine,
        reproduce: reproduce(command, t, runner),
        error: t.error,
        verdict: "unknown",
        retries: [],
        baseStatus: null,
        runs: { current: [attempt(t)], base: [] },
      }));
    report.failures = selected.filter((test) => test.runs.current[0].status === "failed");
    if (verifyFix && !selected.length && !report.diagnostics.length) {
      report.diagnostics.push({ code: "no-tests", stage: "initial", message: "No tests executed." });
    }
    let pending = comparable(selected, first, "initial");
    for (let i = 1; i <= retries && pending.length; i++) {
      log("Retry " + i + ": " + pending.length + " test(s)…");
      const stage = "retry-" + i;
      const retry = await collect(cwd, stage, pending);
      pending = comparable(pending, retry, stage, checkRetry);
    }
    if (!pending.length) return report;

    operation = "base-resolution";
    const base = measure("base-resolution", () => baselineInfo(options.base));
    report.base = base.sha;
    report.baseRef = base.ref;
    report.baseMode = options.base ? "exact" : "merge-base";
    measure("test-changes", () => annotateChanges(report, selected, cwd));
    log("Comparing " + pending.length + " test(s) against " + report.base.slice(0, 8) + "…");
    operation = "checkout";
    await withCheckout(report.base, join(tmp, "base"), async (dir, cache) => {
      if (cache) report.cache = cache;
      pending = report.appliedTests
        ? measure("apply-tests", () => applyTests(dir, pending, report, cwd))
        : pending.filter((test) => onBaseline(dir, test));
      for (let i = 0; i <= baseRetries && pending.length; i++) {
        if (i) log("Baseline retry " + i + ": " + pending.length + " test(s)…");
        const stage = i ? "baseline-" + i : "baseline";
        const result = await collect(dir, stage, pending);
        pending = comparable(pending, result, stage, (test, match) =>
          recordBaseline(test, match, verifyFix),
        );
      }
      // A later run can invalidate an apparent pass or matching failure.
      for (const test of pending) checkBaseline(test);
    }, cwd, { measure, cacheDir: options.cacheDir });
  } catch (error) {
    const gitOperation = ["workspace", "base-resolution", "checkout"].includes(operation);
    const code = error.diagnosticCode ?? (gitOperation ? operation : "runner-error");
    report.diagnostics.push({ code, stage: operation, message: error.message });
    for (const test of selected) {
      if (test.verdict === "unknown" && !test.reasonCode) {
        inconclusive(test, "comparison-error", "Comparison interrupted");
      }
    }
  } finally {
    if (verifyFix) report.verification = selected.map(verification);
    report.problems = report.diagnostics.map(({ stage, message }) =>
      stage.startsWith("retry-") || stage.startsWith("baseline") ? stage + ": " + message : message,
    );
    report.durationMs = Math.round(performance.now() - started);
  }
  return report;
}
