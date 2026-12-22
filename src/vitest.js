import { parseResults } from "./results.js";

const format = {
  label: "Vitest",
  isAssertion(item, errors) {
    return errors.every((error) => /^AssertionError:/.test(error));
  },
  isSuiteError(suite, message, failed) {
    return message || (suite.status === "failed" && !failed);
  },
};

export function parseVitest(report, cwd) {
  return parseResults(report, cwd, format);
}

export const vitest = {
  id: "vitest",
  label: format.label,
  bin: "vitest/vitest.mjs",
  parse: parseVitest,
  conflicts(arg) {
    return ["-w", "-u"].includes(arg) ||
      /^--(watch|reporter|outputFile|output-file|root|dir|update|ui|mergeReports|standalone)(=|$)/.test(arg);
  },
  arguments(args, files, output) {
    if (files.length) {
      // Vitest ORs positional filters, so replace the initial file selection on retry.
      while (args.length && !args[0].startsWith("-")) args.shift();
      args.unshift(...files.map((file) => "./" + file));
    } else if (!args.some((arg) => /^--(?:no-)?include-?task-?location(?:=|$)/i.test(arg))) {
      args.push("--includeTaskLocation");
    }
    if (output) args.push("--run", "--reporter=json", "--outputFile=" + output);
    return args;
  },
  target(test) {
    // Location filters refer to declarations, not stack frames inside test bodies.
    return test.locationKind === "definition" && test.line ? test.file + ":" + test.line : test.file;
  },
};
