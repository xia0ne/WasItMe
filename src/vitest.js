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
  const tests = [];
  const problems = [];

  if (!report || typeof report !== "object" || Array.isArray(report)) {
    return { tests, problems: ["Invalid Vitest report: expected an object"] };
  }
  if (!Array.isArray(report.testResults)) {
    return { tests, problems: ["Invalid Vitest report: missing testResults array"] };
  }

  const root = typeof cwd === "string" ? cwd : "";
  const variants = cwdVariants(root);
  const seen = new Set();
  const reportedDuplicates = new Set();

  for (const suite of report.testResults) {
    if (
      !suite ||
      typeof suite !== "object" ||
      Array.isArray(suite) ||
      typeof suite.name !== "string" ||
      !Array.isArray(suite.assertionResults)
    ) {
      const label =
        suite && typeof suite === "object" && typeof suite.name === "string"
          ? suite.name
          : "(missing name)";
      problems.push(`Invalid Vitest suite result: ${label}`);
      continue;
    }

    const file = relativeFile(suite.name, root, variants);
    let suiteHasFailedTest = false;

    for (const item of suite.assertionResults) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        problems.push(`Invalid test result in ${file || suite.name}`);
        continue;
      }
      const name = testName(item);
      if (!name) {
        problems.push(`Invalid test result in ${file || suite.name}: missing fullName`);
        continue;
      }
      const status = mapStatus(item.status);
      if (!status) {
        problems.push(`Unknown test status "${String(item.status)}" in ${file}: ${name}`);
        continue;
      }
      if (status === "failed") suiteHasFailedTest = true;
      tests.push({
        file,
        name,
        status,
        error: status === "failed" ? firstError(item.failureMessages, variants) : "",
      });

      const key = `${file}\0${name}`;
      if (seen.has(key)) {
        if (!reportedDuplicates.has(key)) {
          reportedDuplicates.add(key);
          problems.push(`Duplicate test name in ${file}: ${name}`);
        }
      } else {
        seen.add(key);
      }
    }

    const suiteMessage = cleanError(suite.message, variants);
    if (suite.status === "failed") {
      if (suiteMessage) problems.push(`Suite failed: ${file}${file ? ": " : ""}${suiteMessage}`);
      else if (!suiteHasFailedTest) problems.push(`Suite failed: ${file}`);
    } else if (suiteMessage) {
      problems.push(`Suite reported an error: ${file}${file ? ": " : ""}${suiteMessage}`);
    }
  }

  const rawUnhandled = [...collectErrors(report.unhandledErrors), ...collectErrors(report.errors)];
  for (const entry of rawUnhandled) {
    const message = cleanError(errorSource(entry), variants);
    problems.push(message ? `Unhandled error: ${message}` : "Unhandled error in Vitest run");
  }

  const hasFailedTest = tests.some((item) => item.status === "failed");
  const reportedFailed = typeof report.numFailedTests === "number" && report.numFailedTests > 0;
  if (reportedFailed && !hasFailedTest) {
    problems.push(`Vitest reported ${report.numFailedTests} failed test(s) but none were found`);
  } else if (report.success === false && !hasFailedTest && problems.length === 0) {
    problems.push("Vitest reported failure without a failed test");
  }

  return { tests, problems };
}
