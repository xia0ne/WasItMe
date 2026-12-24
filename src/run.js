import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { jest } from "./jest.js";
import { playwright } from "./playwright.js";
import { vitest } from "./vitest.js";

function runnerError(diagnosticCode, message) {
  return Object.assign(new Error(message), { diagnosticCode });
}

const runners = { vitest, jest, playwright };

function packageInfo(cwd) {
  const path = join(cwd, "package.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

function scriptRunner(script) {
  if (typeof script !== "string") return;
  const match = /^\s*(vitest|jest|playwright\s+test)(?:\s|$)/.exec(script);
  return match?.[1].split(/\s/)[0];
}

// Inspect declarations only. Loading a runner configuration can execute project code.
export function detectRunners(cwd) {
  const pkg = packageInfo(cwd);
  const script = scriptRunner(pkg.scripts?.test);
  if (script) return [script];
  const configs = new Set();
  for (const entry of readdirSync(cwd, { withFileTypes: true })) {
    const match = /^(vitest|jest|playwright)\.config\.(?:[cm]?[jt]s|json)$/.exec(entry.name);
    if (match && entry.isFile()) configs.add(match[1]);
  }
  if (pkg.jest != null) configs.add("jest");
  if (configs.size) return Object.keys(runners).filter(name => configs.has(name));
  return Object.keys(runners).filter(name => {
    const dependency = name === "playwright" ? "@playwright/test" : name;
    return pkg.devDependencies?.[dependency] || pkg.dependencies?.[dependency];
  });
}

export function selectRunner(command, requested, cwd) {
  const [program] = command;
  if (requested !== undefined && !Object.hasOwn(runners, requested)) {
    throw runnerError("usage", "--runner expects vitest, jest or playwright.");
  }
  if (Object.hasOwn(runners, program)) {
    if (requested && requested !== program) {
      throw runnerError("usage", "--runner conflicts with the test command.");
    }
    return runners[program];
  }
  if (program && !["npm", "pnpm", "yarn"].includes(program)) {
    throw runnerError("usage", "Supported commands: vitest run, jest, playwright test, npm test, pnpm test, yarn test.");
  }
  if (requested) return runners[requested];
  if (!cwd) {
    // Standalone reproducer construction has no selected project directory.
    const script = program && scriptRunner(packageInfo(process.cwd()).scripts?.test);
    return runners[script] ?? vitest;
  }
  const candidates = detectRunners(cwd);
  if (candidates.length > 1) {
    throw runnerError("usage", "Multiple test runners detected: " + candidates.join(", ") + ". Choose one with --runner.");
  }
  return runners[candidates[0]] ?? vitest;
}

export function findRunner(dir, runner) {
  while (true) {
    const bin = join(dir, "node_modules", runner.bin);
    if (existsSync(bin)) return bin;
    if (existsSync(join(dir, ".git")) || dir === dirname(dir)) {
      throw runnerError(
        "missing-" + runner.id,
        "Install " + runner.label + " in this project first, or pass -- pnpm test.",
      );
    }
    dir = dirname(dir);
  }
}

function runnerArgs(runner, command) {
  const [program = runner.id, ...args] = command;
  const direct = program === runner.id;
  if (direct && runner === playwright && command.length && args.shift() !== "test") {
    throw runnerError("usage", "Expected playwright test.");
  }
  if (args[0] === "run" && (!direct || runner === vitest)) args.shift();
  if (!direct) {
    if (args.shift() !== "test") throw runnerError("usage", "Expected a package manager test script.");
    if (args[0] === "--") args.shift();
  }
  const conflict = args.find((arg) => runner.conflicts(arg));
  if (conflict) {
    throw runnerError("usage", "Unsupported " + runner.label + " option: " + conflict);
  }
  return args;
}

export function validateChangedCommand(runner, command) {
  const args = runnerArgs(runner, command);
  if (args.some((arg) => /^--(?:no-?)?(?:changed|pass-?with-?no-?tests)(?:=|$)/i.test(arg))) {
    throw runnerError("usage", "--changed manages runner change selection and empty test runs.");
  }
  // Jest silently disables changedSince when given a positional test path.
  if (runner === jest) {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (!arg.startsWith("-") || /^--(?:all|run-?tests-?by-?path|changed-?files-?with-?ancestor)(?:=|$)/i.test(arg)) {
        throw runnerError("usage", "--changed requires Jest without path filters. Use -t for names and --option=value for other flags.");
      }
      if (/^(?:-t|-c|-w|--(?:test-?name-?pattern|config|max-?workers))$/i.test(arg)) i++;
    }
  }
}

export function validateWorkerOptions(runner, command, cwd) {
  const args = runnerArgs(runner, command);
  if (command.length && command[0] !== runner.id) {
    const script = packageInfo(cwd).scripts?.test;
    if (typeof script === "string") args.push(...script.split(/\s+/));
  }
  const flags = {
    vitest: /^--(?:max-?workers|(?:no-?)?file-?parallelism)(?:=|$)/i,
    jest: /^(?:--(?:run-?in-?band|max-?workers)(?:=|$)|-i$|-w(?:=|\d|$))/i,
    playwright: /^(?:--workers(?:=|$)|-j(?:=|\d|$))/,
  };
  const conflict = args.find(arg => flags[runner.id].test(arg));
  if (conflict) throw runnerError("usage", "--retry-workers conflicts with " + conflict + ".");
}

function invocation(runner, command, files, output, changedBase, cwd) {
  const [program = runner.id] = command;
  const args = runnerArgs(runner, command);
  if (changedBase && runner === playwright) {
    args.push("--only-changed=" + changedBase);
  } else if (changedBase) {
    args.push((runner === jest ? "--changedSince=" : "--changed=") + changedBase, "--passWithNoTests");
  }
  const flags = runner.arguments(args, files, output, cwd);
  if (program === "playwright") flags.unshift("test");
  if (program === runner.id) return [program, ...flags];
  return [program, "test", ...(program === "npm" ? ["--"] : []), ...flags];
}

export function reproduce(command, test, runner = selectRunner(command)) {
  if (runner.reproduce) return runner.reproduce(test);
  const [program, ...args] = invocation(runner, command, [runner.target(test)]);
  const direct = program === runner.id;
  const argv = direct ? ["npx", "--no-install", program] : [program];
  if (runner === playwright) return [...argv, ...args];
  if (direct && runner === vitest) argv.push("run");
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (/^(?:-t|--testNamePattern|--test-name-pattern|--shard)(?:=|$)/.test(arg)) {
      if (!arg.includes("=")) i++;
    } else if (arg !== "--run") {
      argv.push(arg);
    }
  }
  if (!direct && runner === vitest) argv.push("--run");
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
      if (error.code === "ESRCH") return;
      // A cleanup failure must not replace the interruption or escape a timer callback.
      stopped.message += ". Process group " + signal + " failed: " + error.message;
      if (signal !== "SIGKILL" || child.exitCode !== null || child.signalCode !== null) return;
      // A launcher may still be reachable when signaling the whole group is denied.
      if (!child.kill(signal)) child.unref();
    }
  }

  function stop(signal) {
    if (stopped) return;
    stopped = signal
      ? runnerError("interrupted", "Tests interrupted by " + signal)
      : runnerError("timeout", "Tests timed out after " + timeoutSeconds + "s");
    signalGroup("SIGTERM");
    forceTimer = setTimeout(() => {
      forceTimer = undefined;
      signalGroup("SIGKILL");
      // A detached descendant can keep the runner's output pipes open after it exits.
      child.stdout.destroy();
      child.stderr.destroy();
    }, 500);
  }

  const timeout = timeoutSeconds && setTimeout(stop, timeoutSeconds * 1000);
  // MCP disconnects its fork on cancellation. IPC events wait for synchronous
  // checkout work to finish, so cleanup can still run in withCheckout.
  const disconnect = () => stop("disconnect");
  if (process.connected) process.on("disconnect", disconnect);
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    const [code, signal] = await once(child, "close").catch((error) => {
      if (!stopped) throw error;
      stopped.message += ". Runner cleanup failed: " + error.message;
      throw stopped;
    });
    if (stopped) {
      // If the launcher closed before the grace period, stop any remaining workers once.
      if (forceTimer) signalGroup("SIGKILL");
      throw stopped;
    }
    if (signal) throw runnerError("interrupted", "Tests terminated by " + signal);
    return code;
  } finally {
    clearTimeout(timeout);
    clearTimeout(forceTimer);
    process.off("disconnect", disconnect);
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

export async function run(command, cwd, output, files = [], timeoutSeconds, runner, changedBase, workers) {
  if (process.connected === false) throw runnerError("interrupted", "Caller disconnected");
  runner ??= selectRunner(command, undefined, cwd);
  const [program, ...args] = invocation(runner, command, files, output, changedBase, cwd);
  if (workers) args.push((runner === playwright ? "--workers=" : "--maxWorkers=") + workers);
  const direct = program === runner.id;
  if (direct && runner.bin) args.unshift(findRunner(cwd, runner));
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
  if (runner === playwright) {
    env.PLAYWRIGHT_JSON_OUTPUT_FILE = output;
    env.PLAYWRIGHT_LAST_RUN_OUTPUT_FILE = output + ".last-run";
    delete env.PWTEST_WATCH;
    delete env.PWDEBUG;
  }
  // Never inherit a Git index or worktree override in the comparison checkout.
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"]) delete env[key];
  const child = spawn(direct ? process.execPath : program, args, {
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
      "No " + runner.label + " JSON report (exit " + code + "). Check the command.\n" + tail.trim(),
    );
  let report;
  try {
    const raw = JSON.parse(readFileSync(output, "utf8"));
    report = runner.parse(raw, cwd);
    if (changedBase && code === 0 && !report.diagnostics.length) {
      if (runner === playwright && !raw.suites.length) return report;
      if (raw?.success === true && raw.testResults?.length === 0 && raw.numTotalTests === 0) return report;
    }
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
