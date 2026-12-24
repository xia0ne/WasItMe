import { parseArgs, stripVTControlCharacters } from "node:util";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { analyze, emptyReport } from "./analyze.js";
import { agentReport } from "./agent.js";
import { manageCache } from "./cache.js";
import { history, recordingContext, recordRun, retryHistory } from "./history.js";
import { renderHtml } from "./html.js";
import { findGitRoot } from "./workspace.js";
import { projectDefaults } from "./config.js";
import { diagnose } from "./diagnose.js";
import { doctor } from "./doctor.js";
import { init } from "./init.js";
import { browse } from "./terminal.js";
import pkg from "../package.json" with { type: "json" };
import { githubReport } from "./github.js";
import { parseVerdicts, render } from "./report.js";

const help =
  "WasItMe · Check Vitest, Jest or Playwright Test failures against Git\n\n" +
  "  wasitme [options] [-- vitest run | jest | playwright test | npm test | pnpm test | yarn test]\n" +
  "  wasitme mcp         Serve five MCP tools over stdio in the current project\n" +
  "  wasitme init [--yes] [--dry-run] [--runner name] [--json]  Create project defaults\n" +
  "  wasitme doctor [--base ref] [--runner name] [--workspace pkg] [--no-config] [--json]\n" +
  "  wasitme cache status|clear  Inspect or clear this repository's saved dependencies\n" +
  "  wasitme history [--flaky | --regressions | --trend] [--limit N] [--json]\n" +
  "  wasitme history clear [--json]  Clear this repository's recorded runs\n" +
  "  wasitme demo         Run a self-contained Git comparison demo\n" +
  "  wasitme help [demo]  Show command help\n\n" +
  "  --runner <name>    Override detection with vitest, jest or playwright\n" +
  "  --workspace <pkg>  Select one package by name or path from the Git root\n" +
  "  --base <ref>       Compare an exact revision (default: merge base with main)\n" +
  "  --changed          Select tests related to Git changes since the baseline\n" +
  "  --bisect           Locate regressions on the first-parent path from base to HEAD\n" +
  "  --no-config        Ignore wasitme.config.json at the Git root\n" +
  "  --apply-tests-to-base  Run current failing test files against baseline code\n" +
  "  --verify-fix        Verify every current test against the Git baseline\n" +
  "  --retries <n>      Retry selected files 1–5 times (default: 1)\n" +
  "  --retry-workers <auto|n>  Limit workers on retries, baseline and bisect runs\n" +
  "  --base-retries <n> Repeat baseline checks 0–5 times (default: 0)\n" +
  "  --timeout <sec>    Limit each test run in seconds (default: unlimited)\n" +
  "  --only <verdicts>  Filter output by comma-separated verdicts: branch-only,\n" +
  "                     also-on-base, retry-passed, unknown (display only)\n" +
  "  --fail-on <list>   Fail on any (default) or selected verdicts, e.g. branch-only,unknown\n" +
  "  --timings          Break down test, Git, dependency and cleanup time\n" +
  "  --diagnose         Group similar initial failures and suggest checks\n" +
  "  --cache            Reuse verified workspace dependencies for the same base\n" +
  "  --record           Save a local summary for wasitme history\n" +
  "  --verbose          Show stage timings and full errors in the terminal\n" +
  "  --quiet            Hide progress and summarize terminal results\n" +
  "  -i, --interactive  Search cases and inspect attempts in the terminal\n" +
  "  --no-color         Disable terminal colors\n" +
  "  --json             Print a machine-readable report\n" +
  "  --agent            Print compact JSON with counts and up to 10 priority cases\n" +
  "  --markdown         Print a pull request summary\n" +
  "  --github           Emit GitHub Actions annotations, step summary and outputs\n" +
  "  --report <path>    Also save Markdown to a file\n" +
  "  --html <path>      Save an interactive offline HTML report to a new file\n" +
  "  --save-json <path> Save a JSON report to a new file\n" +
  "  --previous <path>  Compare counts to a previous JSON report\n" +
  "  -v, --version      Show the installed version\n" +
  "  -h, --help         Show help\n\n" +
  "Exit: 0 policy passed, 1 matching failure, 2 selected unknown or operational error.\n" +
  "Verification: 0 verified and green, 1 no fix or still failing, 2 inconclusive.\n" +
  "Use --only and --fail-on in failure attribution mode only.";

const demoHelp =
  "wasitme demo [options]\n\n" +
  "Run cart tests in a temporary Git repository with Node.js and Git.\n\n" +
  "  --bisect             Locate the seeded regression commit\n" +
  "  --verify-fix         Verify the seeded fix against the previous code\n" +
  "  --apply-tests-to-base  Try the new discount test against the old code\n" +
  "  --only branch-only   Show just the cart regression\n" +
  "  -i, --interactive    Inspect attempts by case number\n" +
  "  --html <path>        Save an offline report to a new file\n" +
  "  --json               Print the full report as JSON\n" +
  "  --agent              Print compact JSON for automation\n" +
  "  --quiet              Hide progress and case details\n" +
  "  --help               Show this demo help\n\n" +
  "The demo cleans up automatically and exits 0 for the expected results.\n" +
  "JSON exitCode reflects the test policy of the example project.";

function exitCode(report, failOn) {
  if (report.problems.length) return 2;
  if (report.verification) {
    if (report.verification.some((test) => test.verdict === "unknown")) return 2;
    if (report.failures.length) return 1;
    return report.verification.some((test) => test.verdict === "verified-fix") ? 0 : 1;
  }
  const selected = report.failures.filter(
    (test) => failOn.includes("any") || failOn.includes(test.verdict),
  );
  if (selected.some((test) => test.verdict === "unknown")) return 2;
  return selected.length ? 1 : 0;
}

function parseOptions(args, program, mode) {
  const { values } = parseArgs({
    args,
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
      base: { type: "string" },
      changed: { type: "boolean" },
      bisect: { type: "boolean" },
      runner: { type: "string" },
      workspace: { type: "string", multiple: true },
      "apply-tests-to-base": { type: "boolean" },
      "verify-fix": { type: "boolean" },
      "no-config": { type: "boolean" },
      retries: { type: "string" },
      "retry-workers": { type: "string" },
      "base-retries": { type: "string" },
      timeout: { type: "string" },
      only: { type: "string" },
      "fail-on": { type: "string" },
      quiet: { type: "boolean" },
      interactive: { type: "boolean", short: "i" },
      timings: { type: "boolean" },
      diagnose: { type: "boolean" },
      cache: { type: "boolean" },
      record: { type: "boolean" },
      verbose: { type: "boolean" },
      "no-color": { type: "boolean" },
      report: { type: "string" },
      html: { type: "string" },
      "save-json": { type: "string" },
      previous: { type: "string" },
      json: { type: "boolean" },
      agent: { type: "boolean" },
      markdown: { type: "boolean" },
      github: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(mode === "demo" ? demoHelp : help);
    return;
  }
  if (values.version) {
    console.log(pkg.version);
    return;
  }
  if (mode === "doctor") {
    const allowed = ["base", "runner", "workspace", "no-config", "json"];
    const invalid = Object.keys(values).find((name) => !allowed.includes(name));
    if (invalid || program) throw new Error("doctor accepts --base, --runner, --workspace, --no-config and --json.");
  }
  if (mode === "demo") {
    if (program !== undefined) throw new Error("wasitme demo runs its own tests. See wasitme help demo.");
    const unsupported = ["base", "runner", "workspace", "changed", "retry-workers", "record", "cache", "github"];
    const invalid = unsupported.find(name => values[name] !== undefined);
    if (invalid) throw new Error("wasitme demo does not support --" + invalid + ". See wasitme help demo.");
  }
  const config = mode === "demo" ? undefined : projectDefaults(values, program);
  for (const key of ["html", "previous", "save-json"]) {
    if (values[key] !== undefined && !values[key].trim()) throw new Error("--" + key + " requires a file path.");
  }
  if (values.base !== undefined && !values.base.trim()) throw new Error("--base requires a revision.");
  values.retries ??= "1";
  values["base-retries"] ??= "0";
  if (values.agent && (values.json || values.markdown || values.github || values.verbose || values.interactive)) {
    throw new Error("--agent cannot be combined with --json, --markdown, --github, --verbose or --interactive.");
  }
  if (values.json && values.markdown) throw new Error("Choose --json or --markdown.");
  if (values.github && (values.json || values.markdown || values.verbose)) {
    throw new Error("--github cannot be combined with --json, --markdown or --verbose.");
  }
  if (values.quiet && values.verbose) throw new Error("Choose --quiet or --verbose.");
  if (values.interactive) {
    if (values.json || values.github || values.markdown || values.verbose || values.quiet) {
      throw new Error("--interactive requires standard terminal output.");
    }
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("--interactive requires a terminal.");
  }
  if (values.bisect && values["verify-fix"]) throw new Error("Choose --bisect or --verify-fix.");
  if (values.workspace && (values.workspace.length !== 1 || !values.workspace[0].trim())) {
    throw new Error("Specify one package name or path with --workspace.");
  }
  if (values["verify-fix"] && (values.only !== undefined || values["fail-on"] !== undefined)) {
    throw new Error("--verify-fix cannot be combined with --only or --fail-on.");
  }
  const only = parseVerdicts(values.only, "--only");
  const policy = values["fail-on"] ?? "any";
  const failOn = policy === "any" ? ["any"] : parseVerdicts(policy, "--fail-on");
  if (!/^[1-5]$/.test(values.retries)) throw new Error("--retries must be 1–5.");
  const workers = values["retry-workers"];
  if (workers !== undefined && workers !== "auto" &&
      (!/^[1-9]\d*$/.test(workers) || !Number.isSafeInteger(Number(workers)))) {
    throw new Error("--retry-workers requires auto or a positive integer.");
  }
  if (!/^[0-5]$/.test(values["base-retries"])) throw new Error("--base-retries must be 0–5.");
  // Node's timers accept at most 2^31 - 1 milliseconds.
  if (
    values.timeout !== undefined &&
    (!/^[1-9]\d*$/.test(values.timeout) || Number(values.timeout) > 2147483)
  ) {
    throw new Error("--timeout must be an integer from 1 to 2147483 seconds.");
  }
  return { values, only, failOn, config };
}

function summarize({ total, failures }) {
  const counts = { "branch-only": 0, "also-on-base": 0, "retry-passed": 0, unknown: 0 };
  for (const { verdict } of failures) counts[verdict]++;
  return {
    total,
    failed: failures.length,
    branchOnly: counts["branch-only"],
    alsoOnBase: counts["also-on-base"],
    retryPassed: counts["retry-passed"],
    inconclusive: counts.unknown,
  };
}

function compareCounts(report, path) {
  const previous = JSON.parse(readFileSync(path, "utf8"));
  const before = previous?.summary;
  const fields = Object.keys(report.summary);
  if (previous?.schemaVersion !== 1 || !before || !Array.isArray(previous.failures) ||
      fields.some(key => !Number.isSafeInteger(before[key]) || before[key] < 0) ||
      previous.total !== before.total || before.failed > before.total ||
      before.failed !== before.branchOnly + before.alsoOnBase + before.retryPassed + before.inconclusive) {
    throw new Error("--previous expects a WasItMe v1 test report with valid summary counts.");
  }
  if (previous.runner !== report.runner || previous.workspace?.path !== report.workspace?.path ||
      Boolean(previous.verification) !== Boolean(report.verification)) {
    throw new Error("--previous requires the same runner, workspace and verification mode.");
  }
  return Object.fromEntries(fields.map(key => [key, report.summary[key] - before[key]]));
}

function recordError(report, stage, error) {
  report.problems.push(error.message);
  report.diagnostics.push({ code: stage, stage, message: error.message });
  report.exitCode = 2;
}

export function actionInputError(error) {
  const report = emptyReport();
  recordError(report, "usage", error);
  report.summary = summarize(report);
  report.failOn = [];
  githubReport(report);
  return report;
}

export async function main(argv, publish) {
  if (argv[0] === "help") {
    if (argv.length > 2 || (argv.length === 2 && argv[1] !== "demo")) {
      throw new Error("Usage: wasitme help [demo]");
    }
    console.log(argv[1] === "demo" ? demoHelp : help);
    return;
  }
  if (argv[0] === "mcp") {
    if (argv.length !== 1) throw new Error("Usage: wasitme mcp");
    const { serve } = await import("./mcp.js");
    return serve();
  }
  if (argv[0] === "init") return init(argv.slice(1));
  if (argv[0] === "history") return history(argv.slice(1));
  if (argv[0] === "cache" && argv.length === 2 && ["status", "clear"].includes(argv[1])) {
    console.log(manageCache(tmpdir(), findGitRoot(), argv[1]));
    return;
  }
  const split = argv.indexOf("--");
  const args = split < 0 ? argv : argv.slice(0, split);
  const command = split < 0 ? [] : argv.slice(split + 1);
  const demoMode = args[0] === "demo";
  if (args[0] === "doctor") {
    let options;
    try {
      options = parseOptions(args.slice(1), command[0], "doctor");
    } catch (error) {
      return doctor(undefined, args.includes("--json"), error);
    }
    if (options) return doctor(options, options.values.json);
    return;
  }
  const agent = args.includes("--agent");
  const github = !demoMode && args.includes("--github") && !args.includes("--json") && !agent;
  if (github && (!process.env.GITHUB_OUTPUT || !process.env.GITHUB_STEP_SUMMARY)) {
    throw new Error("--github requires GITHUB_OUTPUT and GITHUB_STEP_SUMMARY.");
  }
  let options;
  let report = emptyReport();
  let tmp;
  let recording;
  try {
    options = demoMode ? parseOptions(args.slice(1), command[0], "demo") : parseOptions(args, command[0]);
    if (!options) return;
    const { values } = options;
    if (values.record) recording = recordingContext();
    tmp = mkdtempSync(join(tmpdir(), "wasitme-"));
    const log = values.quiet || values.github || agent ? () => {} : console.error;
    const settings = {
      base: values.base,
      changed: values.changed,
      bisect: values.bisect,
      runner: values.runner,
      workspace: values.workspace?.[0],
      applyTestsToBase: values["apply-tests-to-base"],
      verifyFix: values["verify-fix"],
      timings: values.timings,
      cacheDir: values.cache ? tmpdir() : undefined,
      retries: Number(values.retries),
      retryWorkers: values["retry-workers"] === "auto" ? availableParallelism() : Number(values["retry-workers"] ?? 0),
      baseRetries: Number(values["base-retries"]),
      timeout: values.timeout && Number(values.timeout),
    };
    if (demoMode) {
      const { runDemo } = await import("./demo.js");
      report = await runDemo(settings, tmp, log);
    } else {
      report = await analyze(command, settings, tmp, log);
    }
  } catch (error) {
    if (!options && github) return actionInputError(error);
    if (!args.includes("--json") && !github && !agent) throw error;
    recordError(report, error.diagnosticCode ?? (options ? "runner-error" : "usage"), error);
    if (!github && !agent) console.error("WasItMe: " + error.message);
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
  const { values, only, failOn } = options ?? { values: { json: true }, failOn: [] };
  report.summary = summarize(report);
  report.failOn = failOn;
  report.exitCode = exitCode(report, failOn);
  if (values.previous && report.runner && !report.problems.length) {
    try {
      report.delta = compareCounts(report, values.previous);
    } catch (error) {
      recordError(report, "previous-report", error);
    }
  }
  const output = only
    ? {
        ...report,
        only,
        totalFailures: report.failures.length,
        failures: report.failures.filter((test) => only.includes(test.verdict)),
      }
    : report;
  if (values.diagnose) output.diagnosis = diagnose(output.failures);
  if (values.report) {
    try {
      writeFileSync(values.report, render(output, true, { timings: values.timings }) + "\n", { flag: "wx" });
    } catch (error) {
      recordError(report, "report-write", error);
      output.exitCode = report.exitCode;
    }
  }
  if (recording && report.runner && (report.total || !report.diagnostics.length)) {
    try {
      report.recordedAt = recordRun(recording, report);
      output.recordedAt = report.recordedAt;
    } catch (error) {
      recordError(report, "history-write", error);
      output.exitCode = report.exitCode;
    }
  }
  if (values.html) {
    let counts;
    if (report.recordedAt) {
      try {
        counts = retryHistory(recording, output);
      } catch (error) {
        recordError(report, "history-read", error);
        output.exitCode = report.exitCode;
      }
    }
    try {
      writeFileSync(values.html, renderHtml(output, counts), { flag: "wx", mode: 0o600 });
    } catch (error) {
      recordError(report, "html-write", error);
      output.exitCode = report.exitCode;
    }
  }
  if (values["save-json"]) {
    try {
      writeFileSync(values["save-json"], JSON.stringify(output, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    } catch (error) {
      recordError(report, "json-write", error);
      output.exitCode = report.exitCode;
    }
  }
  if (agent) {
    console.log(JSON.stringify(agentReport(output)));
    return report;
  }
  if (github) {
    if (publish) {
      try {
        await publish(render(output, true, { timings: values.timings }));
      } catch (error) {
        recordError(report, "pr-comment", error);
        output.exitCode = report.exitCode;
      }
    }
    githubReport(output, values.timings);
    return report;
  }
  if (values.markdown) {
    for (const problem of report.problems) console.error(stripVTControlCharacters(problem));
    if (report.changeWarning) console.error(stripVTControlCharacters(report.changeWarning));
  }
  const display = {
    quiet: values.quiet || values.interactive, interactive: values.interactive,
    verbose: values.verbose, timings: values.timings, noColor: values["no-color"],
  };
  console.log(
    values.json ? JSON.stringify(output, null, 2) : render(output, values.markdown, display),
  );
  if (demoMode && !only && !values.json && !values.markdown && !values.quiet && !report.problems.length) {
    if (report.verification) console.log("\nThe new test catches the old $7 total and passes with the fixed $12 total.");
    else if (report.bisect) console.log("\nTry the fix: npx wasitme demo --verify-fix");
    else console.log("\nStart with cart total. Four $3 items should cost $12, but the cart returned $7.\n" +
      "Trace the change: npx wasitme demo --bisect\nCheck the fix:    npx wasitme demo --verify-fix");
  }
  if (values.interactive) await browse(output);
  return report;
}
