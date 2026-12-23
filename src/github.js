import { appendFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { render } from "./report.js";
import { findGitRoot } from "./workspace.js";

function escapeData(value) {
  return stripVTControlCharacters(value).replaceAll("%", "%25")
    .replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

function annotation(level, message, file, line) {
  const properties = ["title=WasItMe"];
  if (file) {
    properties.push("file=" + escapeData(file).replaceAll(":", "%3A").replaceAll(",", "%2C"));
    if (line) properties.push("line=" + line);
  }
  console.log("::" + level + " " + properties.join(",") + "::" + escapeData(message));
}

function annotate(report) {
  // With side-by-side checkouts the project can live below GITHUB_WORKSPACE.
  const root = findGitRoot() ?? process.cwd();
  const dir = resolve(report.workspace?.cwd ?? ".");
  function location(file) {
    if (!file) return;
    const path = relative(root, resolve(dir, file));
    if (path !== ".." && !path.startsWith("../")) return path;
  }
  for (const issue of report.diagnostics) {
    annotation("error", issue.stage + ": " + issue.message, location(issue.file));
  }
  for (const test of report.verification ?? report.failures) {
    if (["verified-fix", "not-reproduced"].includes(test.verdict)) continue;
    const blocking = report.verification || report.failOn.includes("any") || report.failOn.includes(test.verdict);
    const firstBad = test.bisect?.firstBad;
    const detail = firstBad ? " · first bad " + firstBad.sha.slice(0, 8) : "";
    annotation(blocking ? "error" : "warning", test.verdict + ": " + test.name + detail,
      location(test.file), test.failureLine ?? test.line);
  }
}

export function githubReport(report, timings) {
  const { summary } = report;
  const outputs = {
    "exit-code": report.exitCode,
    "base-sha": report.base ?? "",
    "changed-mode": report.changed?.mode ?? "",
    total: summary.total,
    failed: summary.failed,
    "branch-only": summary.branchOnly,
    "also-on-base": summary.alsoOnBase,
    "branch-only-delta": report.delta?.branchOnly ?? "",
    "retry-passed": summary.retryPassed,
    inconclusive: summary.inconclusive,
    "verified-fixes": report.verification?.filter((test) => test.verdict === "verified-fix").length ?? 0,
  };
  const markdown = render(report, true, { timings });
  // GitHub limits the step summary to 1 MiB. Keep complete lines and all outputs.
  let summaryText = "";
  let bytes = 0;
  for (const line of markdown.split("\n")) {
    bytes += Buffer.byteLength(line) + 1;
    if (bytes > 1024 * 1024 - 100) {
      summaryText += "\nSummary truncated. See the step outputs for full counts.\n";
      break;
    }
    summaryText += line + "\n";
  }
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryText);
  appendFileSync(process.env.GITHUB_OUTPUT,
    Object.entries(outputs).map(([key, value]) => key + "=" + value + "\n").join(""));
  const total = summary.total + (summary.total === 1 ? " test" : " tests");
  console.log("WasItMe · " + summary.failed + " failed / " + total + " · exit " + report.exitCode);
  annotate(report);
}
