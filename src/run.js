import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { parseVitest } from "./vitest.js";

function findVitest(dir) {
  while (true) {
    const bin = join(dir, "node_modules/vitest/vitest.mjs");
    if (existsSync(bin)) return bin;
    if (existsSync(join(dir, ".git")) || dir === dirname(dir))
      throw new Error("Install Vitest in this project first, or pass -- pnpm test.");
    dir = dirname(dir);
  }
}

function invocation(command, cwd, files) {
  const [program = "vitest", ...args] = command;
  const runner = program === "vitest";
  if (!runner && !["npm", "pnpm", "yarn"].includes(program)) {
    throw new Error("Supported commands: vitest run, npm test, pnpm test, yarn test.");
  }
  if (args[0] === "run") args.shift();
  if (!runner) {
    if (args.shift() !== "test") throw new Error("Expected a package manager test script.");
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
    throw new Error(
      "WasItMe manages the Vitest root, run mode and JSON reporter. Remove conflicting options.",
    );
  }
  if (files.length) {
    // Vitest ORs positional filters. Replace leading file filters, preserving options and their values.
    while (args.length && !args[0].startsWith("-")) args.shift();
    args.unshift(...files.map((file) => "./" + file));
  }
  if (runner) return [process.execPath, findVitest(cwd), ...args];
  return [program, "test", ...(program === "npm" ? ["--"] : []), ...args];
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
      ? "Tests interrupted by " + signal
      : "Tests timed out after " + timeoutSeconds + "s";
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
      throw new Error(stopped);
    }
    if (signal) throw new Error("Tests terminated by " + signal);
    return code;
  } finally {
    clearTimeout(timeout);
    clearTimeout(forceTimer);
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

export async function run(command, cwd, output, files = [], timeoutSeconds) {
  const [program, ...args] = invocation(command, cwd, files);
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
  const child = spawn(program, args, {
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
    throw new Error(
      "No Vitest JSON report (exit " + code + "). Check the command.\n" + tail.trim(),
    );
  const report = parseVitest(JSON.parse(readFileSync(output, "utf8")), cwd);
  // A suite load error can explain a nonzero exit even when all collected assertions passed.
  if (!report.blockedFiles.size) {
    if (code !== 0 && !report.tests.some((t) => t.status === "failed")) {
      report.problems.push("Runner exited " + code + " without a failed assertion.");
      report.globalProblem = true;
    }
    if (!report.tests.length) {
      report.problems.push("No tests collected.");
      report.globalProblem = true;
    }
  }
  return report;
}
