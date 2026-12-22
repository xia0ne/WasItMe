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
