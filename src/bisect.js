import { join } from "node:path";
import { IncompatibleCheckout } from "./dependencies.js";
import { applyTestFile, commitDetails, firstParentHistory, hasTestFile, withCheckout } from "./git.js";
import { testLookup } from "./results.js";

function classify(test, match, run, previous) {
  if (run.globalProblem || run.blockedFiles.has(test.file)) {
    const issue = run.diagnostics.find((issue) => !issue.file || issue.file === test.file);
    return { status: "skipped", reason: issue?.message ?? "Incomplete test run or suite error" };
  }
  if (match === null) return { status: "skipped", reason: "Duplicate test name" };
  if (!match || match.status === "skipped") return { status: "skipped", reason: "Test missing or skipped" };
  if (match.retried) return { status: "unstable", reason: "Runner retried the test" };
  const status = match.status === "passed" ? "good" : "bad";
  if (previous && previous.status !== status) {
    return { status: "unstable", reason: "Test changed outcome between runs" };
  }
  if (status === "bad" && (!test.error || match.error !== test.error)) {
    return { status: "skipped", reason: "Failure differs from the current error" };
  }
  return { status };
}

async function inspectRevision(sha, targets, report, context) {
  const { tmp, cwd, collect, measure, baseRetries } = context;
  const outcomes = new Map();
  try {
    await withCheckout(sha, join(tmp, "revision"), async (dir, cache, checkout) => {
      if (cache) {
        report.cache ??= { reusedFiles: 0, copiedFiles: 0 };
        report.cache.reusedFiles += cache.reusedFiles;
        report.cache.copiedFiles += cache.copiedFiles;
      }
      const unavailable = new Map();
      for (const file of new Set(targets.map((test) => test.file))) {
        if (report.appliedTests) {
          try {
            applyTestFile(dir, file, report.runner, cwd);
          } catch (error) {
            unavailable.set(file, error.message);
          }
        } else if (!hasTestFile(checkout, dir, file)) {
          unavailable.set(file, "Missing test file");
        }
      }
      let pending = targets.filter((test) => {
        if (!unavailable.has(test.file)) return true;
        outcomes.set(test, { status: "skipped", reason: unavailable.get(test.file) });
        return false;
      });
      for (let i = 0; i <= baseRetries && pending.length; i++) {
        const stage = "bisect-" + sha + "-" + (i + 1);
        const result = await collect(dir, stage, pending, true);
        const interruption = result.diagnostics.find((issue) => issue.code === "interrupted");
        if (interruption) throw Object.assign(new Error(interruption.message), { diagnosticCode: "interrupted" });
        const lookup = testLookup(result.tests);
        pending = pending.filter((test) => {
          const outcome = classify(test, lookup(test), result, outcomes.get(test));
          outcomes.set(test, outcome);
          return outcome.status === "good" || outcome.status === "bad";
        });
      }
    }, cwd, { measure, cacheDir: context.cacheDir, cacheBase: report.base });
  } catch (error) {
    // Treat incompatible historical installs as gaps. Runner interruption and
    // checkout cleanup errors must end the entire search.
    if (!(error instanceof IncompatibleCheckout)) throw error;
    for (const test of targets) outcomes.set(test, { status: "skipped", reason: error.message });
  }
  return outcomes;
}

// Search around an untestable midpoint, keeping the known boundaries intact.
function midpoint(good, bad, skipped) {
  const middle = Math.floor((good + bad) / 2);
  for (let offset = 0; middle - offset > good || middle + offset < bad; offset++) {
    if (middle - offset > good && !skipped.has(middle - offset)) return middle - offset;
    if (middle + offset < bad && !skipped.has(middle + offset)) return middle + offset;
  }
}

async function locate(commits, probe) {
  let good = 0;
  let bad;
  const probes = [];
  const skipped = new Set();
  function unresolved(reason) {
    return { status: "inconclusive", lastGood: commits[good], knownBad: commits[bad], reason, probes };
  }

  // The working tree can contain uncommitted changes. Establish a committed bad
  // endpoint before attributing anything to history.
  let next = commits.length - 1;
  while (next > good) {
    const sha = commits[next];
    const result = await probe(next);
    probes.push({ sha, ...result });
    if (result.status === "unstable") return unresolved(result.reason);
    if (result.status === "good") {
      good = next;
    } else if (result.status === "bad") {
      bad = next;
    } else {
      if (bad === undefined) return unresolved("Cannot establish HEAD as failing: " + result.reason);
      skipped.add(next);
    }
    if (bad === undefined) break;
    if (bad === good + 1) {
      return { status: "found", lastGood: commits[good], firstBad: commitDetails(commits[bad]), probes };
    }
    // A long run of incompatible manifests must not turn bisection into a full scan.
    if (skipped.size >= 8) return unresolved("Eight revisions could not be tested.");
    next = midpoint(good, bad, skipped);
    if (next === undefined) return unresolved("Untestable revisions separate the passing and failing commits.");
  }
  return { status: "working-tree", lastGood: commits[good], probes };
}

export async function bisect(report, context) {
  const targets = report.failures.filter((test) => test.verdict === "branch-only");
  if (!targets.length) return;
  const commits = firstParentHistory(report.base);
  const history = { head: commits.at(-1), commitCount: commits.length - 1, checkedCommits: 0 };
  report.bisect = history;
  const observations = new Map();
  for (const test of targets) {
    test.bisect = await locate(commits, async (index) => {
      if (!observations.has(index)) {
        const sha = commits[index];
        context.log("Checking " + sha.slice(0, 8) + " for " + targets.length + " regression(s)…");
        history.checkedCommits++;
        observations.set(index, await inspectRevision(sha, targets, report, context));
      }
      return observations.get(index).get(test);
    });
  }
  for (const test of targets) {
    // A probe needed for another test can disprove a single pass-to-fail transition.
    if (test.bisect.status === "found") {
      const { firstBad, probes } = test.bisect;
      const boundary = commits.indexOf(firstBad.sha);
      for (const [index, results] of observations) {
        const outcome = results.get(test);
        if (outcome.status === "skipped" || outcome.status === (index < boundary ? "good" : "bad")) continue;
        probes.push({ sha: commits[index], ...outcome });
        test.bisect = {
          status: "inconclusive", lastGood: report.base, knownBad: history.head, probes,
          reason: outcome.reason ?? "Observed a passing revision after a failing one",
        };
        break;
      }
    }
    if (test.bisect.status === "inconclusive") {
      report.diagnostics.push({
        code: "bisect-inconclusive", stage: "bisect", file: test.file, name: test.name,
        message: test.name + ": " + test.bisect.reason,
      });
    }
  }
}
