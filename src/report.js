import { stripVTControlCharacters, styleText } from "node:util";

const labels = {
  "branch-only": ["Branch only", "red"],
  "also-on-base": ["Also on base", "cyan"],
  "retry-passed": ["Passed on retry", "yellow"],
  unknown: ["Inconclusive", "magenta"],
};

const verificationLabels = {
  "verified-fix": ["Verified fix", "green"],
  "not-reproduced": ["Not reproduced", "cyan"],
  "still-failing": ["Still failing", "red"],
  "introduced-failure": ["Introduced failure", "red"],
  unknown: labels.unknown,
};

export function parseVerdicts(value, flag) {
  if (value === undefined) return;
  const verdicts = value.split(",").map((part) => part.trim());
  if (verdicts.some((name) => !Object.hasOwn(labels, name))) {
    const choices = Object.keys(labels).join(", ");
    throw new Error(flag + " expects a comma-separated list of " + choices + ".");
  }
  return [...new Set(verdicts)];
}

export function clean(text) {
  return stripVTControlCharacters(text)
    .replace(/\p{Cc}+/gu, " ")
    .trim();
}

function code(value) {
  return (
    "<code>" +
    clean(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll("|", "&#124;")
      .replaceAll("`", "&#96;") +
    "</code>"
  );
}

export function elapsed(ms) {
  if (ms > 0 && ms < 1) return "<1ms";
  return ms >= 1000 ? (ms / 1000).toFixed(2) + "s" : Math.round(ms) + "ms";
}

function quote(arg) {
  if (/^[a-zA-Z0-9_./:@+-]+$/.test(arg)) return arg;
  return "'" + arg.replaceAll("'", "'\\''") + "'";
}

export function rerunCommand(test, cwd) {
  if ([cwd, ...test.reproduce].some((arg) => /\p{Cc}/u.test(arg))) return;
  const command = test.reproduce.map(quote).join(" ");
  return cwd && cwd !== "." ? "(cd " + quote("./" + cwd) + " && " + command + ")" : command;
}

export function changeNote(test, verbose) {
  if (test.fileChange === "added") return "New test file";
  if (test.fileChange === "unchanged") return verbose ? "Test file unchanged" : "";
  const notes = [];
  if (test.previousFile) notes.push("Renamed from " + test.previousFile);
  if (test.changedLines?.includes(test.line)) {
    notes.push(
      test.locationKind === "definition" ? "Test definition line changed" : "Failure line changed",
    );
  }
  if (test.changedLines?.includes(test.failureLine)) {
    notes.push("Failure line changed");
  }
  if (!notes.length && test.fileChange === "modified") return "Test file modified";
  return notes.join(" · ");
}

function history(runs, verbose) {
  return runs
    .map((run) => {
      if (!verbose || run.durationMs == null) return run.status;
      return run.status + " (" + elapsed(run.durationMs) + ")";
    })
    .join(" → ");
}

function errorLines(message, verbose, width) {
  const parts = stripVTControlCharacters(message).split(/\r?\n/).map(clean).filter(Boolean);
  if (verbose) return parts;
  const preview = parts.slice(0, 3).map((line) => {
    if (line.length <= width) return line;
    return Array.from(line).slice(0, width - 1).join("") + "…";
  });
  if (parts.length > preview.length) preview.push("…");
  return preview;
}

export function testLocation(test) {
  const file = test.line ? test.file + ":" + test.line : test.file;
  return test.failureLine ? file + " (failure at line " + test.failureLine + ")" : file;
}

export function testDetails(test, { verbose, width, cwd, quiet }) {
  const lines = [];
  const note = changeNote(test, verbose);
  if (note) lines.push("    " + clean(note));
  if (!quiet) lines.push(...attemptLines(test, verbose, Math.max(24, width), cwd));
  if (test.bisect) lines.push(...bisectLines(test.bisect, false));
  return lines;
}

function attemptLines(test, verbose, width, cwd) {
  const lines = [];
  if (test.reason) lines.push(clean(test.reason));
  const attempts = [];
  const errors = new Map();
  if (test.error) errors.set(test.error, "");
  if (test.verdict === "verified-fix" || test.reasonCode === "base-unavailable") {
    const error = test.runs.base.at(-1)?.error;
    if (error) errors.set(error, "Base");
  }
  const histories = [
    ["Current", test.runs?.current],
    ["Base", test.runs?.base],
  ];
  for (const [label, runs] of histories) {
    if (!runs?.length) continue;
    attempts.push(label + "  " + history(runs, verbose));
    if (verbose) {
      for (const [index, run] of runs.entries()) {
        if (run.error && !errors.has(run.error)) {
          errors.set(run.error, label + " attempt " + (index + 1));
        }
      }
    }
  }
  const summary = attempts.join("    ");
  if (summary.length > width - 4) lines.push(...attempts);
  else if (summary) lines.push(summary);
  for (const [message, label] of errors) {
    if (label) lines.push(label);
    lines.push(...errorLines(message, verbose, width - 4));
  }
  if (test.reproduce?.length) {
    // Replacing control characters would silently change the command being copied.
    const command = rerunCommand(test, cwd);
    if (!command) {
      lines.push("See --json for exact rerun arguments (contains control characters).");
    } else {
      if (command.length + 11 > width) lines.push("Rerun", command);
      else lines.push("Rerun  " + command);
    }
  }
  return lines.map((line) => "    " + line);
}

function bisectLines(result, markdown) {
  const format = markdown ? code : clean;
  const lines = ["Last good  " + format(result.lastGood.slice(0, 8))];
  if (result.firstBad) {
    const { sha, subject, author } = result.firstBad;
    lines.push("First bad  " + format(sha.slice(0, 8)), "Commit  " + format(subject), "Author  " + format(author));
  } else if (result.status === "working-tree") {
    lines.push("Working tree only · HEAD passed");
  } else {
    if (result.knownBad) lines.push("Known bad  " + format(result.knownBad.slice(0, 8)));
    lines.push("Bisect inconclusive · " + format(result.reason));
  }
  for (const probe of result.probes) {
    if (probe.status === "skipped") lines.push("Skipped  " + format(probe.sha.slice(0, 8)) + " · " + format(probe.reason));
  }
  return lines.map((line) => (markdown ? "  - " : "    ") + line);
}

export function deltaLine(delta) {
  const signed = n => n > 0 ? "+" + n : String(n);
  return "Since previous report · " + signed(delta.total) + " tests · " + signed(delta.failed) + " failed · " +
    signed(delta.branchOnly) + " branch only · " + signed(delta.alsoOnBase) + " also on base · " +
    signed(delta.retryPassed) + " passed on retry · " + signed(delta.inconclusive) + " inconclusive";
}

function appendDiagnosis(lines, report, markdown, quiet) {
  const title = "Failure patterns (" + report.diagnosis.length + ")";
  lines.push("", markdown ? "**" + title + "**" : title);
  const format = markdown ? code : clean;
  for (const { category, match, members, hint } of report.diagnosis) {
    const count = match === "single" ? "1 failure" : members.length + " failures · " + match + " match";
    lines.push("- " + category + " · " + count + " — " + hint);
    if (quiet && !markdown) continue;
    for (const index of members) {
      const { file, name } = report.failures[index];
      lines.push((markdown ? "  - " : "    ") + format(file + " › " + name));
    }
  }
}

function headingLines(report, markdown, { quiet, verbose, timings }) {
  const { failures, total, base, problems } = report;
  const failed = report.totalFailures ?? failures.length;
  const heading =
    !total && problems.length
      ? "Test run incomplete"
      : failed + " failed / " + total + (total === 1 ? " test" : " tests");
  const time = report.durationMs == null ? "" : " · " + elapsed(report.durationMs);
  const lines = [(markdown ? "### " : "") + "WasItMe · " + heading + time];
  if (report.delta) lines.push(deltaLine(report.delta));
  const format = markdown ? code : clean;
  if (report.workspace) {
    const { name, path } = report.workspace;
    lines.push("Workspace  " + format(name ? name + " · " + path : path));
  }
  if (report.recordedAt && !markdown) lines.push("Saved to local history · " + report.recordedAt);
  if (report.cache) {
    const { reusedFiles, copiedFiles } = report.cache;
    lines.push("Dependency cache  " + reusedFiles + " files reused · " + copiedFiles + " copied");
  }
  if (report.verification) {
    const skipped = total - report.verification.length;
    lines.push("Fix verification · exit " + report.exitCode + (skipped ? " · skipped " + skipped : ""));
  }
  if (base) {
    const ref = report.baseRef ? report.baseRef + " @ " : "";
    const label = report.baseMode === "merge-base" ? "Merge base with " : "Base  ";
    lines.push(label + format(ref + base.slice(0, 8)));
    if (report.appliedTests) lines.push("Current test files applied to base: " + report.appliedTests.length);
  }
  if (report.changed) {
    const { mode, files, testFiles, reason } = report.changed;
    const count = files.length + (files.length === 1 ? " changed file" : " changed files");
    if (mode === "none") lines.push("No changes since the base. Test runner skipped.");
    else if (mode === "full") lines.push(count + " · Full test scope · " + format(reason));
    else if (!testFiles.length && !problems.length) lines.push(count + " · No related tests found.");
    else {
      const label = testFiles.length === 1 ? " related test file" : " related test files";
      lines.push(count + " · " + testFiles.length + label);
    }
  }
  if (report.only) {
    lines.push("Showing " + failures.length + " of " + failed + " · " + report.only.join(", "));
  }
  if (report.bisect) {
    const { checkedCommits, commitCount } = report.bisect;
    lines.push("Bisect  " + checkedCommits + " of " + commitCount + " first-parent commits checked");
  }
  if (report.failOn && !report.failOn.includes("any")) {
    lines.push("Fail on " + report.failOn.join(", ") + " · exit " + report.exitCode);
  }
  if ((timings || (verbose && !markdown)) && report.stages?.length) {
    lines.push("", markdown ? "**Stage timings**" : "Stage timings");
    for (const { stage, durationMs, workers } of report.stages) {
      const limit = workers ? " · worker limit " + workers : "";
      lines.push((markdown ? "- " : "  ") + format(stage) + "  " + elapsed(durationMs) + limit);
    }
  }
  if (!failed && !report.verification && !problems.length && (!report.changed || total) && (!quiet || markdown)) {
    lines.push("", "No failed tests. No comparison needed.");
  }
  return lines;
}

export function render(report, markdown = false, options = {}) {
  const { failures, problems, verification } = report;
  const { quiet, verbose, noColor, width = process.stdout.columns || 100 } = options;
  const lines = headingLines(report, markdown, options);
  if (report.diagnosis?.length) appendDiagnosis(lines, report, markdown, quiet);
  const colored = !markdown && !noColor && process.stdout.isTTY;
  const groups = verification ? verificationLabels : labels;
  for (const [verdict, [label, color]] of Object.entries(groups)) {
    const group = (verification ?? failures).filter((t) => t.verdict === verdict);
    if (!group.length) continue;
    const title = label + "  " + group.length;
    if (!quiet || markdown) lines.push("");
    if (markdown) lines.push("**" + label + " (" + group.length + ")**");
    else lines.push(colored ? styleText(color, title) : title);
    if (options.interactive) continue;
    for (const test of group) {
      if (quiet && !markdown && !test.bisect) continue;
      const at = testLocation(test);
      if (markdown) {
        const fields = [at + " › " + test.name, changeNote(test, false), test.reason].filter(Boolean);
        lines.push("- " + fields.map(code).join(" · "));
        if (test.bisect) lines.push(...bisectLines(test.bisect, true));
      } else {
        const name = clean(test.name);
        const location = clean(at);
        if (name.length + location.length + 7 > width) lines.push("  " + name, "    " + location);
        else lines.push("  " + name + "  ·  " + location);
        lines.push(...testDetails(test, { verbose, quiet, width, cwd: report.workspace?.cwd }));
      }
    }
  }
  if (report.changeWarning && !markdown) lines.push("", "  ! " + clean(report.changeWarning));
  if (problems.length) {
    lines.push("");
    if (markdown) lines.push("Analysis incomplete. See the local log for details.");
    else lines.push(...problems.map((message) => "  ! " + clean(message)));
  }
  return lines.join("\n").trimEnd();
}
