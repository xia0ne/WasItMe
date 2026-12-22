import { parseResults } from "./results.js";

const format = {
  label: "Jest",
  isAssertion(item, errors) {
    // A negated matcher can fail with pass=true. A thrown Error has no matcherResult.
    const details = item.failureDetails;
    return (
      Array.isArray(details) &&
      details.length === errors.length &&
      details.every((detail) => typeof detail?.matcherResult?.pass === "boolean")
    );
  },
  isSuiteError(suite, message, failed) {
    // Jest repeats all assertion messages here, sometimes alongside an afterAll error.
    if (failed) return /^\s*● Test suite failed to run\s*$/m.test(message);
    return suite.status === "failed" || message;
  },
};

export function parseJest(report, cwd) {
  return parseResults(report, cwd, format);
}
