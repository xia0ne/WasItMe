import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { gitCommonDir, gitRoot, headCommit } from "./git.js";
import { clearRuns, historyLimit, loadRuns, saveRun } from "./history-store.js";
import { clean } from "./report.js";

const help = [
  "wasitme --record [options]  Save a local summary of this run",
  "wasitme history [--flaky | --regressions | --trend] [--limit N] [--json]",
  "wasitme history clear [--json]",
  "",
  "Show the latest 10 results by default. A flaky candidate passed on retry in at least two runs.",
  "The latest " + historyLimit + " recorded runs are shared by worktrees of this repository.",
].join("\n");

function directory() {
  return join(gitCommonDir(), "wasitme-history-v1");
}

// Resolve the repository and commit before handing control to the test runner.
export function recordingContext() {
  try {
    return { root: gitRoot(), directory: directory(), head: headCommit() };
  } catch (error) {
    throw Object.assign(new Error("Cannot record local history: " + error.message), { diagnosticCode: "history-write" });
  }
}

export function recordRun(context, report) {
  const recordedAt = new Date().toISOString();
  const cwd = resolve(report.workspace?.cwd ?? ".");
  // Project only the evidence needed for history. Errors and reproducer argv
  // may contain private values and can dwarf the rest of the report.
  const failures = report.failures.map((test) => ({
    file: relative(context.root, resolve(cwd, test.file)),
    name: test.name,
    verdict: test.verdict,
    firstBad: test.bisect?.firstBad?.sha,
  }));
  saveRun(context.directory, {
    recordedAt,
    head: context.head,
    base: report.base,
    runner: report.runner,
    directory: relative(context.root, cwd) || ".",
    mode: report.verification ? "verify-fix" : report.bisect ? "bisect" : "compare",
    changedMode: report.changed?.mode,
    exitCode: report.exitCode,
    durationMs: report.durationMs,
    summary: report.summary,
    verifiedFixes: report.verification?.filter((test) => test.verdict === "verified-fix").length,
    diagnostics: [...new Set(report.diagnostics.map((issue) => issue.code))],
    failures,
  });
  return recordedAt;
}

function flakyTests(runs) {
  const tests = new Map();
  for (const { runner, recordedAt, failures } of runs) {
    const seen = new Set();
    for (const { file, name, verdict } of failures) {
      if (verdict !== "retry-passed") continue;
      const key = JSON.stringify([runner, file, name]);
      if (seen.has(key)) continue;
      seen.add(key);
      if (!tests.has(key)) tests.set(key, { runner, file, name, count: 0, lastSeen: recordedAt });
      tests.get(key).count++;
    }
  }
  // Runs arrive newest first, so a stable sort keeps the latest observation first on ties.
  return [...tests.values()].filter((test) => test.count >= 2).sort((a, b) => b.count - a.count);
}

export function retryHistory(context, report) {
  const counts = new Map();
  const cwd = resolve(report.workspace?.cwd ?? ".");
  for (const test of flakyTests(readHistory(context.directory))) {
    if (test.runner !== report.runner) continue;
    const file = relative(cwd, resolve(context.root, test.file));
    counts.set(JSON.stringify([file, test.name]), test.count);
  }
  return counts;
}

function regressions(runs) {
  return runs.flatMap(({ recordedAt, runner, head, base, failures }) => failures
    .filter((test) => test.verdict === "branch-only")
    .map(({ file, name, firstBad }) => ({ recordedAt, runner, head, base, file, name, firstBad })));
}

function query(args) {
  const clear = args[0] === "clear";
  const { values } = parseArgs({
    args: clear ? args.slice(1) : args,
    options: {
      help: { type: "boolean", short: "h" },
      json: { type: "boolean" },
      flaky: { type: "boolean" },
      regressions: { type: "boolean" },
      trend: { type: "boolean" },
      limit: { type: "string" },
    },
  });
  if (values.help) return;
  const views = [values.flaky, values.regressions, values.trend].filter(Boolean);
  if (clear && (views.length || values.limit !== undefined)) {
    throw new Error("history clear only accepts --json.");
  }
  if (views.length > 1) throw new Error("Choose --flaky, --regressions or --trend.");
  const limit = values.limit ?? "10";
  if (!/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(Number(limit))) {
    throw new Error("--limit requires a positive integer.");
  }
  const dir = directory();
  if (clear) return { view: "clear", cleared: clearRuns(dir) };
  const runs = readHistory(dir);
  const recordedRuns = runs.length;
  if (values.trend) {
    const trend = runs.slice(0, Number(limit)).reverse().map(({ recordedAt, runner, directory, head, mode, changedMode, summary }) =>
      ({ recordedAt, runner, directory, head, mode, changedMode, summary }));
    return { view: "trend", recordedRuns, trend };
  }
  if (values.flaky) return { view: "flaky", recordedRuns, flaky: flakyTests(runs).slice(0, Number(limit)) };
  if (values.regressions) {
    return { view: "regressions", recordedRuns, regressions: regressions(runs).slice(0, Number(limit)) };
  }
  return { view: "runs", recordedRuns, runs: runs.slice(0, Number(limit)) };
}

function readHistory(dir) {
  const runs = loadRuns(dir);
  for (const run of runs) {
    if (!run?.summary || typeof run.recordedAt !== "string" || !Array.isArray(run.failures) ||
        run.failures.some((test) => typeof test?.name !== "string" || typeof test.file !== "string")) {
      throw new Error("Invalid WasItMe history entry in " + dir);
    }
  }
  return runs;
}

function renderHistory(result) {
  const { view, recordedRuns } = result;
  if (view === "clear") return "Recorded runs cleared for this repository: " + result.cleared;
  if (!recordedRuns) return "No recorded runs. Use wasitme --record to save a run.";
  const titles = { runs: "Recent runs", flaky: "Flaky candidates", regressions: "Branch-only failures", trend: "Regression trend" };
  const lines = [titles[view] + " · " + recordedRuns + (recordedRuns === 1 ? " recorded run" : " recorded runs")];
  if (view === "trend") {
    lines.push("Branch only · " + result.trend.map(row => row.summary.branchOnly).join(" → "));
  }
  if (!result[view].length) lines.push("No matching tests.");
  for (const row of result[view]) {
    const fields = [row.recordedAt ?? row.lastSeen, row.runner];
    if (view !== "flaky") fields.push(row.head ? "HEAD " + row.head.slice(0, 8) : "unborn HEAD");
    if (view === "runs" || view === "trend") {
      if (row.directory !== ".") fields.push(row.directory);
      fields.push(row.mode);
      if (row.changedMode) fields.push("changed=" + row.changedMode);
      const { failed, total, branchOnly, retryPassed } = row.summary;
      fields.push(failed + " failed / " + total + (total === 1 ? " test" : " tests"));
      if (branchOnly || view === "trend") fields.push(branchOnly + " branch only");
      if (retryPassed) fields.push(retryPassed + " passed on retry");
      if (row.verifiedFixes !== undefined) fields.push(row.verifiedFixes + " verified");
      if (view === "runs") fields.push("exit " + row.exitCode);
    } else {
      fields.push(row.file + " › " + row.name);
      if (view === "flaky") fields.push("passed on retry in " + row.count + " runs");
      if (row.base) fields.push("base " + row.base.slice(0, 8));
      if (row.firstBad) fields.push("first bad " + row.firstBad.slice(0, 8));
    }
    lines.push(clean(fields.join(" · ")));
  }
  return lines.join("\n");
}

export function history(args) {
  const json = args.includes("--json");
  try {
    const result = query(args);
    if (!result) return console.log(help);
    const report = { schemaVersion: 1, exitCode: 0, ...result };
    console.log(json ? JSON.stringify(report, null, 2) : renderHistory(result));
    return report;
  } catch (error) {
    const report = { schemaVersion: 1, exitCode: 2, error: error.message };
    if (json) console.log(JSON.stringify(report, null, 2));
    else console.error("WasItMe: " + clean(error.message));
    return report;
  }
}
