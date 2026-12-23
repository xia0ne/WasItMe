import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

const STACK_LINE_RE = /^\s+at\s+|^\s*at\s+.*(?:file:\/\/|:\d+:\d+|<anonymous>)|^\s*❯\s+.*:\d+:\d+/;

function cwdVariants(cwd) {
  // On macOS the runner may print /private/tmp for a checkout created under /tmp.
  const paths = new Set();
  try {
    paths.add(realpathSync(cwd));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  paths.add(cwd);
  return [...paths].filter(Boolean).map((dir) => dir.replaceAll("\\", "/").replace(/\/$/, ""));
}

function relativeFile(name, cwd, variants) {
  const file = (name.startsWith("file://") ? fileURLToPath(name) : name).replaceAll("\\", "/");
  for (const dir of variants) {
    if (file.startsWith(dir + "/")) return file.slice(dir.length + 1);
  }
  if (/^[A-Za-z]:\//.test(file)) return path.win32.relative(cwd, file).replaceAll("\\", "/");
  return path.posix.isAbsolute(file) ? path.posix.relative(cwd, file) : path.posix.normalize(file);
}

function cleanError(value, variants) {
  if (typeof value !== "string") return "";
  let text = stripVTControlCharacters(value).replace(/\r\n?/g, "\n");
  for (const dir of variants) {
    if (/^[A-Za-z]:\//.test(dir)) {
      text = text.replaceAll(dir.replaceAll("/", "\\") + "\\", "").replaceAll("\\", "/");
    }
    text = text.replaceAll("file://" + dir + "/", "").replaceAll(dir + "/", "");
  }
  return text
    .split("\n")
    .filter((line) => !STACK_LINE_RE.test(line))
    .join("\n")
    .trim();
}

function coordinate(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function failureFrame(message, file, cwd, variants) {
  for (const frame of stripVTControlCharacters(message).split(/\r?\n/)) {
    const match = /^\s*(?:at|❯)\s+(?:async\s+)?(.+):(\d+):(\d+)(\)?)\s*$/.exec(frame);
    if (!match) continue;
    const source = match[4] ? match[1].slice(match[1].indexOf("(") + 1) : match[1];
    const line = Number(match[2]);
    const column = Number(match[3]);
    if (!coordinate(line) || !coordinate(column)) continue;
    try {
      if (relativeFile(source, cwd, variants) === file) return { line, column };
    } catch (error) {
      // A malformed file URL in a stack frame need not invalidate the test report.
      if (!source.startsWith("file://")) throw error;
    }
  }
}

function testDetails(item, file, cwd, variants, format) {
  const details = { error: "" };
  if (coordinate(item.location?.line)) {
    details.locationKind = "definition";
    details.line = item.location.line;
    if (coordinate(item.location.column)) details.column = item.location.column;
  }
  if (item.status !== "failed") return details;
  const messages = collectErrors(item.failureMessages);
  const errors = messages.map((message) => cleanError(message, variants));
  // A second error can indicate a broken hook alongside the failed expectation.
  if (errors.length && format.isAssertion(item, errors)) {
    details.assertionFailure = true;
  }
  for (const [i, error] of errors.entries()) {
    if (!error) continue;
    details.error = error;
    const frame = failureFrame(messages[i], file, cwd, variants);
    if (frame && !details.line) {
      details.locationKind = "failure";
      details.line = frame.line;
      details.column = frame.column;
    } else if (frame && frame.line !== details.line) {
      details.failureLine = frame.line;
    }
    break;
  }
  return details;
}

function errorSource(value) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    if (typeof value.stack === "string") return value.stack;
    if (typeof value.message === "string") return value.message;
    if (value.error !== undefined) return errorSource(value.error);
  }
  return "";
}

function collectErrors(value) {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function testName(item) {
  if (typeof item.fullName === "string" && item.fullName) return item.fullName;
  const ancestors = Array.isArray(item.ancestorTitles)
    ? item.ancestorTitles.filter((title) => typeof title === "string" && title)
    : [];
  const title = typeof item.title === "string" ? item.title : "";
  return [...ancestors, title].filter(Boolean).join(" ");
}

function mapStatus(status) {
  if (status === "passed" || status === "failed" || status === "skipped") return status;
  if (status === "todo" || status === "pending" || status === "disabled") return "skipped";
  return null;
}

export function testLookup(tests) {
  const key = (test) => JSON.stringify([test.file, test.name]);
  const byName = new Map();
  for (const test of tests) {
    const id = key(test);
    byName.set(id, byName.has(id) ? null : test);
  }
  return (test) => byName.get(key(test));
}

export function parseResults(report, cwd, format) {
  const result = {
    tests: [],
    diagnostics: [],
    blockedFiles: new Set(),
    globalProblem: false,
    get problems() {
      return this.diagnostics.map((item) => item.message);
    },
  };
  const { tests, diagnostics, blockedFiles } = result;

  function problem(message, file, code = "invalid-report") {
    diagnostics.push({ code, message, file });
    if (file) blockedFiles.add(file);
    else result.globalProblem = true;
  }

  if (!report || typeof report !== "object" || Array.isArray(report)) {
    problem(`Invalid ${format.label} report: expected an object`);
    return result;
  }
  if (!Array.isArray(report.testResults)) {
    problem(`Invalid ${format.label} report: missing testResults array`);
    return result;
  }

  const root = typeof cwd === "string" ? cwd : "";
  const variants = cwdVariants(root);
  const seen = new Set();
  const reportedDuplicates = new Set();
  let suiteErrors = 0;

  for (const suite of report.testResults) {
    if (typeof suite?.name !== "string" || !suite.name) {
      problem(`Invalid ${format.label} suite result: (missing name)`);
      continue;
    }

    const file = relativeFile(suite.name, root, variants);
    if (!Array.isArray(suite.assertionResults)) {
      problem(`Invalid ${format.label} suite result: ${suite.name}`, file);
      continue;
    }
    let suiteHasFailedTest = false;

    for (const item of suite.assertionResults) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        problem(`Invalid test result in ${file || suite.name}`, file);
        continue;
      }
      const name = testName(item);
      if (!name) {
        problem(`Invalid test result in ${file || suite.name}: missing fullName`, file);
        continue;
      }
      const status = mapStatus(item.status);
      if (!status) {
        problem(`Unknown test status "${String(item.status)}" in ${file}: ${name}`, file);
        continue;
      }
      if (status === "failed") suiteHasFailedTest = true;
      const test = { file, name, status, ...testDetails(item, file, root, variants, format) };
      if (item.selector) test.selector = item.selector;
      if (item.invocations > 1) test.retried = true;
      if (Number.isFinite(item.duration) && item.duration >= 0) test.durationMs = item.duration;
      tests.push(test);

      const key = `${file}\0${name}`;
      if (seen.has(key)) {
        if (!reportedDuplicates.has(key)) {
          reportedDuplicates.add(key);
          // Only this identity is ambiguous. Other tests in the file can still be compared.
          diagnostics.push({
            code: "duplicate-name",
            message: `Duplicate test name in ${file}: ${name}`,
            file,
            name,
          });
        }
      } else {
        seen.add(key);
      }
    }

    const suiteMessage = cleanError(suite.message, variants);
    if (format.isSuiteError(suite, suiteMessage, suiteHasFailedTest)) {
      suiteErrors++;
      const label = suite.status === "failed" ? "Suite failed" : "Suite reported an error";
      const detail = suiteMessage ? ": " + suiteMessage : "";
      problem(`${label}: ${file}${detail}`, file, "suite-error");
    }
  }

  if (report.wasInterrupted) problem(format.label + " run interrupted", undefined, "interrupted");
  if (report.numRuntimeErrorTestSuites > suiteErrors) {
    problem(format.label + " reported an unidentified suite error", undefined, "suite-error");
  }
  const rawUnhandled = [...collectErrors(report.unhandledErrors), ...collectErrors(report.errors)];
  for (const entry of rawUnhandled) {
    const message = cleanError(errorSource(entry), variants);
    const detail = message ? `Unhandled error: ${message}` : `Unhandled error in ${format.label} run`;
    problem(detail, undefined, "unhandled-error");
  }

  const hasFailedTest = tests.some((item) => item.status === "failed");
  const reportedFailed = typeof report.numFailedTests === "number" && report.numFailedTests > 0;
  if (reportedFailed && !hasFailedTest) {
    problem(`${format.label} reported ${report.numFailedTests} failed test(s) but none were found`);
  } else if (
    report.success === false && !hasFailedTest && !blockedFiles.size && !result.globalProblem
  ) {
    problem(format.label + " reported failure without a failed test", undefined, "runner-error");
  }

  return result;
}
