import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

const STACK_LINE_RE = /^\s+at\s+|^\s*at\s+.*(?:file:\/\/|:\d+:\d+|<anonymous>)|^\s*❯\s+.*:\d+:\d+/;

function cwdVariants(cwd) {
  // On macOS, Vitest may print /private/tmp even if the checkout was created under /tmp.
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

function firstError(messages, variants) {
  const list = Array.isArray(messages) ? messages : typeof messages === "string" ? [messages] : [];
  for (const message of list) {
    const cleaned = cleanError(message, variants);
    if (cleaned) return cleaned;
  }
  return "";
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

export function parseVitest(report, cwd) {
  const result = { tests: [], problems: [], blockedFiles: new Set(), globalProblem: false };
  const { tests, problems, blockedFiles } = result;

  function problem(message, file) {
    problems.push(message);
    if (file) blockedFiles.add(file);
    else result.globalProblem = true;
  }

  if (!report || typeof report !== "object" || Array.isArray(report)) {
    problem("Invalid Vitest report: expected an object");
    return result;
  }
  if (!Array.isArray(report.testResults)) {
    problem("Invalid Vitest report: missing testResults array");
    return result;
  }

  const root = typeof cwd === "string" ? cwd : "";
  const variants = cwdVariants(root);
  const seen = new Set();
  const reportedDuplicates = new Set();

  for (const suite of report.testResults) {
    if (typeof suite?.name !== "string" || !suite.name) {
      problem("Invalid Vitest suite result: (missing name)");
      continue;
    }

    const file = relativeFile(suite.name, root, variants);
    if (!Array.isArray(suite.assertionResults)) {
      problem(`Invalid Vitest suite result: ${suite.name}`, file);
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
      const test = {
        file,
        name,
        status,
        error: status === "failed" ? firstError(item.failureMessages, variants) : "",
      };
      if (Number.isFinite(item.duration) && item.duration >= 0) test.durationMs = item.duration;
      tests.push(test);

      const key = `${file}\0${name}`;
      if (seen.has(key)) {
        if (!reportedDuplicates.has(key)) {
          reportedDuplicates.add(key);
          // Only this identity is ambiguous. Other tests in the file can still be compared.
          problems.push(`Duplicate test name in ${file}: ${name}`);
        }
      } else {
        seen.add(key);
      }
    }

    const suiteMessage = cleanError(suite.message, variants);
    if (suiteMessage) {
      const label = suite.status === "failed" ? "Suite failed" : "Suite reported an error";
      problem(`${label}: ${file}: ${suiteMessage}`, file);
    } else if (suite.status === "failed" && !suiteHasFailedTest) {
      problem(`Suite failed: ${file}`, file);
    }
  }

  const rawUnhandled = [...collectErrors(report.unhandledErrors), ...collectErrors(report.errors)];
  for (const entry of rawUnhandled) {
    const message = cleanError(errorSource(entry), variants);
    problem(message ? `Unhandled error: ${message}` : "Unhandled error in Vitest run");
  }

  const hasFailedTest = tests.some((item) => item.status === "failed");
  const reportedFailed = typeof report.numFailedTests === "number" && report.numFailedTests > 0;
  if (reportedFailed && !hasFailedTest) {
    problem(`Vitest reported ${report.numFailedTests} failed test(s) but none were found`);
  } else if (
    report.success === false && !hasFailedTest && !blockedFiles.size && !result.globalProblem
  ) {
    problem("Vitest reported failure without a failed test");
  }

  return result;
}
