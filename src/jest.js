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

// These modes can rewrite snapshots, suppress the report or change the scope on retry.
const managed = new Set([
  "watch", "watchall", "updatesnapshot", "json", "outputfile", "rootdir", "noci",
  "listtests", "showconfig", "clearcache", "init", "findrelatedtests", "onlychanged",
  "onlyfailures", "changedsince", "lastcommit", "testpathpattern", "testpathpatterns",
]);

function focusedArgs(args, files) {
  const flags = [];
  let readingFiles = true;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (/^--run-?tests-?by-?path(?:=|$)/i.test(arg)) {
      readingFiles = true;
      continue;
    }
    if (arg === "--shard" || arg.startsWith("--shard=")) {
      if (arg === "--shard") i++;
      continue;
    }
    if (readingFiles && !arg.startsWith("-")) continue;
    // Keep option values such as the config path or a -t expression intact.
    if (!/^(?:-i|--(?:run-?in-?band|ci|silent|verbose|no-cache))$/i.test(arg)) readingFiles = false;
    flags.push(arg);
  }
  // Jest normally interprets paths as regexes, including brackets in filenames.
  return ["--runTestsByPath", ...files.map((file) => "./" + file), ...flags];
}

export const jest = {
  id: "jest",
  label: format.label,
  bin: "jest/bin/jest.js",
  parse: parseJest,
  conflicts(arg) {
    if (!arg.startsWith("--")) return /^-[uof](?:=|$)/.test(arg);
    const option = arg.split("=", 1)[0].replaceAll("-", "").toLowerCase();
    return managed.has(option) || arg === "--ci=false";
  },
  arguments(args, files, output) {
    if (files.length) args = focusedArgs(args, files);
    // CI mode prevents Jest from writing new snapshots into the user's project.
    if (!args.includes("--ci")) args.push("--ci");
    if (output) args.push("--testLocationInResults", "--json", "--outputFile=" + output);
    return args;
  },
  target(test) {
    return test.file;
  },
};
