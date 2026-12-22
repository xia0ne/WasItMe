import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { parseVitest } from "./vitest.js";

function runnerError(diagnosticCode, message) {
  return Object.assign(new Error(message), { diagnosticCode });
}

function findVitest(dir) {
  while (true) {
    const bin = join(dir, "node_modules/vitest/vitest.mjs");
    if (existsSync(bin)) return bin;
    if (existsSync(join(dir, ".git")) || dir === dirname(dir))
      throw runnerError(
        "missing-vitest",
        "Install Vitest in this project first, or pass -- pnpm test.",
      );
    dir = dirname(dir);
  }
}

function invocation(command, files) {
  const [program = "vitest", ...args] = command;
  const runner = program === "vitest";
  if (!runner && !["npm", "pnpm", "yarn"].includes(program)) {
    throw runnerError("usage", "Supported commands: vitest run, npm test, pnpm test, yarn test.");
  }
  if (args[0] === "run") args.shift();
  if (!runner) {
    if (args.shift() !== "test") throw runnerError("usage", "Expected a package manager test script.");
    if (args[0] === "--") args.shift();
  }
  if (
    args.some(
      (arg) =>
        /^--(watch|reporter|outputFile|output-file|root|dir|update|ui|mergeReports|standalone)(=|$)/.test(
          arg,
        ) || ["-w", "-u"].includes(arg),
    )
  ) {
    throw runnerError(
      "usage",
      "WasItMe manages the Vitest root, run mode and JSON reporter. Remove conflicting options.",
    );
  }
  if (files.length) {
    // Vitest ORs positional filters. Replace leading file filters, preserving options and their values.
    while (args.length && !args[0].startsWith("-")) args.shift();
    args.unshift(...files.map((file) => "./" + file));
  }
  if (runner) return [program, ...args];
  return [program, "test", ...(program === "npm" ? ["--"] : []), ...args];
}

export function reproduce(command, test) {
  // Location filters refer to declarations. A stack frame may point inside the test body.
  const target =
    test.locationKind === "definition" && test.line ? test.file + ":" + test.line : test.file;
  const [program, ...args] = invocation(command, [target]);
  const argv = program === "vitest" ? ["npx", "--no-install", "vitest", "run"] : [program];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (/^(?:-t|--testNamePattern|--test-name-pattern|--shard)(?:=|$)/.test(arg)) {
      if (!arg.includes("=")) i++;
    } else if (arg !== "--run") {
      argv.push(arg);
    }
  }
  if (program !== "vitest") argv.push("--run");
  // Parameterized cases share a declaration line. Match the entire reported name literally.
  const name = test.name
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\p{Cc}/gu, (c) => "\\x" + c.charCodeAt(0).toString(16).padStart(2, "0"));
  return [...argv, "-t", "^" + name + "$"];
}

async function waitForRunner(child, timeoutSeconds) {
  let stopped;
  let forceTimer;
  function signalGroup(signal) {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, signal);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }

  function stop(signal) {
    if (stopped) return;
    stopped = signal
      ? runnerError("interrupted", "Tests interrupted by " + signal)
      : runnerError("timeout", "Tests timed out after " + timeoutSeconds + "s");
    signalGroup("SIGTERM");
    forceTimer = setTimeout(() => {
      signalGroup("SIGKILL");
      // A detached descendant can keep the runner's output pipes open after it exits.
      child.stdout.destroy();
      child.stderr.destroy();
    }, 500);
  }

  const timeout = timeoutSeconds && setTimeout(stop, timeoutSeconds * 1000);
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    const [code, signal] = await once(child, "close");
    if (stopped) {
      // A package manager can exit before its workers, even if they closed their pipes.
      signalGroup("SIGKILL");
      throw stopped;
    }
    if (signal) throw runnerError("interrupted", "Tests terminated by " + signal);
    return code;
  } finally {
    clearTimeout(timeout);
    clearTimeout(forceTimer);
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

export async function run(command, cwd, output, files = [], timeoutSeconds) {
  const [program, ...args] = invocation(command, files);
  if (program === "vitest") args.unshift(findVitest(cwd));
  // Only the initial report supplies the source links shown to the user.
  if (!files.length && !args.some((arg) => /^--(?:no-)?include-?task-?location(?:=|$)/i.test(arg))) {
    args.push("--includeTaskLocation");
  }
  args.push("--run", "--reporter=json", "--outputFile=" + output);
  const env = {
    ...process.env,
    PWD: cwd,
    INIT_CWD: cwd,
    PATH: join(cwd, "node_modules/.bin") + delimiter + process.env.PATH,
  };
  // pnpm 11 can otherwise install dependencies (and rewrite the lockfile) before a script.
  if (program === "pnpm") {
    env.pnpm_config_verify_deps_before_run = "false";
    env.npm_config_verify_deps_before_run = "false";
  }
  // Never inherit a Git index or worktree override in the comparison checkout.
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"]) delete env[key];
  const child = spawn(program === "vitest" ? process.execPath : program, args, {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let tail = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk) => {
      tail = (tail + chunk).slice(-2000);
    });
  }
  const code = await waitForRunner(child, timeoutSeconds);
  if (!existsSync(output))
    throw runnerError(
      "missing-report",
      "No Vitest JSON report (exit " + code + "). Check the command.\n" + tail.trim(),
    );
  let report;
  try {
    report = parseVitest(JSON.parse(readFileSync(output, "utf8")), cwd);
  } catch (error) {
    throw runnerError("invalid-report", error.message);
  }
  // A suite load error can explain a nonzero exit even when all collected assertions passed.
  if (!report.blockedFiles.size) {
    if (code !== 0 && !report.tests.some((t) => t.status === "failed")) {
      report.diagnostics.push({
        code: "runner-error",
        message: "Runner exited " + code + " without a failed assertion.",
      });
      report.globalProblem = true;
    }
    if (!report.tests.length) {
      report.diagnostics.push({ code: "no-tests", message: "No tests collected." });
      report.globalProblem = true;
    }
  }
  return report;
}
