import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { analyze } from "./analyze.js";
import { cartExample, commitRegression } from "./demo-cart.js";

function demoRunner({ bisect, verifyFix, applyTestsToBase }) {
  const flags = [];
  if (bisect) flags.push("--bisect");
  if (verifyFix) flags.push("--verify-fix");
  else if (applyTestsToBase) flags.push("--apply-tests-to-base");
  return {
    id: "demo",
    label: "WasItMe demo",
    arguments(args, files, output) {
      return [
        "--test-reporter=" + new URL("./demo-reporter.js", import.meta.url).href,
        "--test-reporter-destination=" + output, "math.test.js",
      ];
    },
    parse(tests) {
      return { tests, diagnostics: [], blockedFiles: new Set() };
    },
    reproduce() {
      return ["npx", "wasitme", "demo", ...flags];
    },
  };
}

function prepareProject({ verifyFix, bisect }) {
  const { initial, prepareCart } = cartExample("demo", { verify: verifyFix, bisect });
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: "pipe" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "WasItMe Demo");
  git("config", "user.email", "demo@example.invalid");
  writeFileSync("package.json", JSON.stringify({ private: true, type: "module" }));
  writeFileSync("math.test.js", initial);
  git("add", "package.json", "math.test.js");
  const repo = { git, write: writeFileSync };
  prepareCart(repo);
  if (bisect) return commitRegression(repo);
}

function checkResults(report, expectedBad) {
  if (report.problems.length) return;
  if (expectedBad) {
    if (report.failures[0]?.bisect?.firstBad?.sha !== expectedBad) throw new Error("Demo regression not found.");
    return;
  }
  const verdicts = (report.verification ?? report.failures).map(test => test.verdict);
  const expected = report.verification
    ? ["not-reproduced", "verified-fix"]
    : ["branch-only", "also-on-base", "retry-passed", report.appliedTests ? "also-on-base" : "unknown"];
  if (verdicts.join() !== expected.join()) throw new Error("Unexpected demo results: " + verdicts.join(", "));
}

export async function runDemo(settings, tmp, log) {
  const root = join(tmp, "project");
  mkdirSync(root);
  const cwd = process.cwd();
  // Git hooks can export the caller's index and work tree. Child processes
  // can inherit the native environment even after process.env is reassigned.
  const saved = {};
  try {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith("GIT_") || key === "NODE_TEST_CONTEXT") {
        saved[key] = process.env[key];
        delete process.env[key];
      }
    }
    process.env.GIT_CONFIG_GLOBAL = "/dev/null";
    process.env.GIT_CONFIG_NOSYSTEM = "1";
    process.chdir(root);
    log("WasItMe demo · Cart tests in a temporary Git repository");
    const expectedBad = prepareProject(settings);
    const report = await analyze([], {
      ...settings, base: settings.bisect ? "cart-base" : "HEAD", builtinRunner: demoRunner(settings),
    }, tmp, log);
    checkResults(report, expectedBad);
    return report;
  } finally {
    delete process.env.GIT_CONFIG_GLOBAL;
    delete process.env.GIT_CONFIG_NOSYSTEM;
    Object.assign(process.env, saved);
    process.chdir(cwd);
  }
}
