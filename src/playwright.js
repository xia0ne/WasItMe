import { resolve } from "node:path";
import { parseResults } from "./results.js";

const format = {
  label: "Playwright Test",
  isAssertion(item, errors) {
    // The JSON reporter exposes matcher text, but no structured matcher result.
    return errors.length === 1 && /^Error: expect\([^\n]*\)\.(?:not\.)?to\w+\(/.test(errors[0]);
  },
  isSuiteError(suite, message) {
    return Boolean(message);
  },
};

function literal(value) {
  return value.replace(/[.*+?^$\{\}()|[\]\\]/g, "\\$&")
    .replace(/\p{Cc}/gu, (c) => "\\x" + c.charCodeAt(0).toString(16).padStart(2, "0"));
}

function assertion(test, spec, titles) {
  const { projectName, expectedStatus, results } = test;
  const first = results[0];
  let status = first?.status ?? "skipped";
  const firstError = first?.error?.stack ?? first?.error?.message ?? first?.error?.value;
  const failures = [firstError ?? first?.errors?.[0]?.message];
  for (const extra of first?.errors?.slice(1) ?? []) failures.push(extra.message);
  if (expectedStatus === "failed") {
    // An expected failure is neither a passing baseline nor a verified fix.
    if (status === "failed") status = "skipped";
    else if (status === "passed") {
      status = "failed";
      failures[0] = "Expected to fail, but passed.";
    }
  }
  if (status === "timedOut") status = "failed";
  const name = [...titles.slice(1), spec.title].join(" › ");
  // Playwright grep includes the project, file, describe titles and optional tags.
  const tagged = "(?: @\\S+)*";
  const grep = [projectName, ...titles, spec.title].map(literal).join(tagged + " ") + tagged;
  return {
    fullName: projectName ? "[" + projectName + "] " + name : name,
    selector: { projectName, grep },
    status,
    duration: first?.duration,
    location: spec,
    invocations: results.length,
    failureMessages: failures.filter(Boolean),
  };
}

export function parsePlaywright(report, cwd) {
  if (!Array.isArray(report?.suites) || !Array.isArray(report.config?.projects) || !report.config.rootDir) {
    throw new Error("Invalid Playwright Test report: expected suites, config.projects and config.rootDir.");
  }
  const projects = report.config.projects.map((project) => project.name);
  if (new Set(projects).size !== projects.length) {
    throw new Error("Playwright Test projects require unique names for comparison.");
  }
  const testResults = [];
  let wasInterrupted = false;
  function visit(suite, parents, file) {
    const titles = suite.title ? [...parents, suite.title] : parents;
    const assertionResults = [];
    for (const spec of suite.specs) {
      for (const test of spec.tests) {
        if (test.results.some((r) => r.status === "interrupted")) wasInterrupted = true;
        assertionResults.push(assertion(test, spec, titles));
      }
    }
    if (assertionResults.length) {
      // Browser setup failures are reported on individual tests. A missing executable
      // cannot prove a regression, even when the baseline never opened a browser.
      const launch = assertionResults.find((item) => /^Error: browserType\.launch/.test(item.failureMessages[0]));
      testResults.push({ name: file, assertionResults, message: launch?.failureMessages[0] });
    }
    for (const child of suite.suites ?? []) visit(child, titles, file);
  }
  for (const suite of report.suites) visit(suite, [], resolve(report.config.rootDir, suite.file));
  const result = parseResults({
    testResults, wasInterrupted, errors: report.errors, numFailedTests: report.stats?.unexpected,
  }, cwd, format);
  // The same locator can be polled a different number of times before timeout.
  // Only normalize the call log, leaving expected/received values intact.
  for (const test of result.tests) {
    const log = test.error.lastIndexOf("\nCall log:\n");
    if (log < 0 || !test.error.startsWith("Error: expect(locator)")) continue;
    test.error = test.error.slice(0, log) + test.error.slice(log)
      .replace(/^ +\d+ × locator resolved to /gm, "  - locator resolved to ");
  }
  return result;
}

// Preserve option values when replacing positional file regexes for retries.
function focused(args, reproduce = false) {
  const kept = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("-")) continue;
    if (arg === "--project") {
      if (!reproduce) kept.push(arg);
      while (args[i + 1] && !args[i + 1].startsWith("-")) {
        i++;
        if (!reproduce) kept.push(args[i]);
      }
      continue;
    }
    if (reproduce && /^(?:--project|-g|--grep|-G|--grep-invert)(?:=|$)/.test(arg)) {
      if (!arg.includes("=")) i++;
      continue;
    }
    kept.push(arg);
    if (/^(?:-c|-j|-g|-G|--(?:config|workers|browser|global-timeout|timeout|trace|tsconfig|grep|grep-invert))$/.test(arg)) {
      kept.push(args[++i]);
    }
  }
  return kept;
}

const managed = ["--retries=0", "--repeat-each=1", "--update-snapshots=none"];
const conflicts = new Set([
  "--", "--ui", "--ui-host", "--ui-port", "--debug", "--list", "--last-failed", "--last-failed-file",
  "--only-changed", "--output", "--retries", "--repeat-each", "--reporter", "--add-reporter",
  "--update-snapshots", "--update-source-method", "--shard", "--shuffle", "--pass-with-no-tests",
  "--max-failures", "--test-list", "--test-list-invert",
]);

export const playwright = {
  id: "playwright",
  label: format.label,
  bin: "@playwright/test/cli.js",
  parse: parsePlaywright,
  conflicts(arg) {
    return /^-[ux]/.test(arg) || conflicts.has(arg.split("=", 1)[0]);
  },
  arguments(args, files, output, cwd) {
    if (!output) return [...focused(args, true), ...managed, ...files[0]];
    if (files.length) {
      const targets = files.map((file) => "/^" + literal(resolve(cwd, file)) + "$/");
      args = [...targets, ...focused(args)];
    }
    return [...args, ...managed, "--reporter=json", "--output=" + output + ".artifacts"];
  },
  target(test) {
    const { projectName, grep } = test.selector;
    const target = ["//" + literal(test.file) + "$/", "--grep=/^" + grep + "$/"];
    if (projectName) target.push("--project=" + projectName);
    return target;
  },
};
