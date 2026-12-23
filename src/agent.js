const priority = [
  "branch-only", "introduced-failure", "still-failing", "unknown",
  "verified-fix", "retry-passed", "also-on-base", "not-reproduced",
];

function shorten(value) {
  return value?.length > 240 ? value.slice(0, 239) + "…" : value;
}

function compactCase({ file, name, line, failureLine, verdict, reasonCode, reason, bisect }) {
  return {
    file, name: shorten(name), line: failureLine ?? line, verdict, reasonCode, reason: shorten(reason),
    bisect: bisect && {
      status: bisect.status, firstBad: bisect.firstBad?.sha, lastGood: bisect.lastGood,
      knownBad: bisect.knownBad, reason: shorten(bisect.reason),
    },
  };
}

export function agentReport(report) {
  const { total, failed, branchOnly, alsoOnBase, retryPassed, inconclusive } = report.summary;
  const selected = report.verification ?? report.failures;
  const cases = selected.toSorted((a, b) => priority.indexOf(a.verdict) - priority.indexOf(b.verdict))
    .slice(0, 10).map(compactCase);
  const verification = report.verification && {};
  for (const { verdict } of report.verification ?? []) {
    verification[verdict] = (verification[verdict] ?? 0) + 1;
  }
  const focus = cases.filter(test => ["branch-only", "introduced-failure", "still-failing"].includes(test.verdict));
  const diagnostics = report.diagnostics.slice(0, 5).map(({ code, stage, file, name, message }) =>
    ({ code, stage, file, name: shorten(name), message: shorten(message) }));
  return {
    schemaVersion: 1, exitCode: report.exitCode, runner: report.runner, base: report.base,
    workspace: report.workspace?.path, changed: report.changed && {
      mode: report.changed.mode, reason: report.changed.reason, testFileCount: report.changed.testFiles.length,
    },
    failOn: verification ? undefined : report.failOn, only: report.only,
    total, failed, branchOnly, existing: alsoOnBase, retryPassed, unknown: inconclusive,
    verification, appliedTestCount: report.appliedTests?.length, delta: report.delta, recordedAt: report.recordedAt,
    suggestedFocus: [...new Set(focus.map(test => test.line ? test.file + ":" + test.line : test.file))],
    cases, omittedCases: selected.length - cases.length || undefined,
    diagnostics, omittedDiagnostics: report.diagnostics.length - diagnostics.length || undefined,
    changeWarning: shorten(report.changeWarning),
  };
}
