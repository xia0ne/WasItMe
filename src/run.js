import { spawn } from "node:child_process";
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

export async function run(command, cwd, output, files = []) {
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
  const stop = () => {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const code = await new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code, signal) =>
        signal ? reject(new Error("Tests terminated by " + signal)) : resolve(code),
      );
    });
    if (!existsSync(output))
      throw new Error(
        "No Vitest JSON report (exit " + code + "). Check the command.\n" + tail.trim(),
      );
    const report = parseVitest(JSON.parse(readFileSync(output, "utf8")), cwd);
    if (code !== 0 && !report.tests.some((t) => t.status === "failed")) {
      report.problems.push("Runner exited " + code + " without a failed assertion.");
    }
    if (!report.tests.length) report.problems.push("No tests collected.");
    return report;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
