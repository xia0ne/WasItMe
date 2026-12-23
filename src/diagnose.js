const checks = {
  assertion: "Compare the expected and received values with the fixture inputs.",
  timeout: "Check for unfinished async work and slow setup hooks.",
  connection: "Check the service address and whether the service was ready.",
  module: "Check dependency installation and import resolution in the selected package.",
  runtime: "Inspect the failing expression and the values passed into it.",
  other: "Rerun the failing case in isolation and inspect its setup.",
};

function categoryOf(error) {
  const firstLine = error.split("\n", 1)[0];
  if (/^(?:AssertionError\b|(?:Error: )?expect\()/.test(firstLine)) return "assertion";
  if (/\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN)\b/.test(firstLine)) return "connection";
  if (/\b(?:TimeoutError|timed out|test timeout|exceeded timeout|timeout \d+\s*ms exceeded)\b/i.test(firstLine)) return "timeout";
  if (/\b(?:ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|Cannot find (?:module|package)|Failed to resolve import)\b/.test(firstLine)) return "module";
  if (/^(?:Type|Reference|Syntax|Range)Error:/.test(firstLine)) return "runtime";
  return "other";
}

function signature(error) {
  // Preserve assertion values, including timestamps and IDs in expected/actual diffs.
  if (categoryOf(error) === "assertion") return error;
  // Escape literal placeholders before inserting the normalized tokens.
  return error
    .replaceAll("%", "%25")
    .replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)\b/g, "%timestamp")
    .replace(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/gi, "%uuid");
}

function evidence(tests) {
  const [first] = tests;
  if (!first.error) return "No error message was reported.";
  const commit = first.bisect?.firstBad?.sha;
  if (commit && tests.every((test) => test.bisect?.firstBad?.sha === commit)) {
    return "Inspect the first failing commit " + commit.slice(0, 8) + ".";
  }
  if (tests.some((test) => test.verdict !== first.verdict)) {
    return "Verdicts differ. Check each comparison before assuming a common cause.";
  }
  if (first.verdict === "branch-only") {
    if (tests.some((test) => test.changedLines?.length)) return "Inspect the changed test lines first.";
    return "The baseline passed. Inspect branch changes.";
  }
  if (first.verdict === "also-on-base") return "The same error occurred on the baseline.";
  if (first.verdict === "retry-passed") return "A retry passed. Check for order-dependent state.";
  return "Attribution is inconclusive. Review the comparison gaps.";
}

export function diagnose(failures) {
  const groups = new Map();
  for (const [index, test] of failures.entries()) {
    // An absent error provides no evidence that two failures are related.
    const key = test.error ? signature(test.error) : index;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(index);
  }
  const patterns = [];
  for (const members of groups.values()) {
    const tests = members.map((index) => failures[index]);
    const { error } = tests[0];
    const category = categoryOf(error);
    let match = "single";
    if (tests.length > 1) match = tests.every((test) => test.error === error) ? "exact" : "normalized";
    patterns.push({ category, match, members, hint: evidence(tests) + " " + checks[category] });
  }
  return patterns.sort((a, b) => b.members.length - a.members.length);
}
