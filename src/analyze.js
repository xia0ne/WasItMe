import { join } from "node:path";
import { existsSync } from "node:fs";
import { baseline, withCheckout } from "./git.js";
import { run } from "./run.js";

const key = (test) => JSON.stringify([test.file, test.name]);
const files = (failures) => [...new Set(failures.map((t) => t.file))];

function index(tests) {
  const byName = new Map();
  for (const test of tests) {
    const id = key(test);
    byName.set(id, byName.has(id) ? null : test);
  }
  return byName;
}

export async function analyze(command, options, tmp, log) {
  const cwd = process.cwd();
  log("Running tests…");
  let first;
  try {
    first = await run(command, cwd, join(tmp, "initial.json"));
  } catch (error) {
    return { total: 0, base: null, failures: [], problems: [error.message] };
  }
  const failures = first.tests
    .filter((t) => t.status === "failed")
    .map((t) => ({
      file: t.file,
      name: t.name,
      error: t.error,
      verdict: "unknown",
      retries: [],
      baseStatus: null,
    }));
  const report = { total: first.tests.length, base: null, failures, problems: first.problems };
  if (!failures.length || first.problems.length) return report;
  const original = index(first.tests);
  let pending = failures.filter((t) => original.get(key(t)));
  async function collect(dir, stage) {
    const result = await run(command, dir, join(tmp, stage + ".json"), files(pending));
    if (result.problems.length) throw new Error(stage + ": " + result.problems.join("; "));
    return index(result.tests);
  }
  try {
    for (let i = 1; i <= options.retries && pending.length; i++) {
      log("Retry " + i + ": " + pending.length + " failing test(s)…");
      const retry = await collect(cwd, "retry-" + i);
      pending = pending.filter((t) => {
        const match = retry.get(key(t));
        t.retries.push(match?.status ?? "missing");
        if (match?.status === "passed") t.verdict = "retry-passed";
        else if (!match) t.reason = "Missing on retry";
        else if (match.status === "skipped") t.reason = "Skipped on retry";
        else if (match.error !== t.error) t.reason = "Different failure on retry";
        else return true;
        return false;
      });
    }
    if (pending.length) {
      report.base = baseline(options.base);
      log("Comparing " + pending.length + " test(s) against " + report.base.slice(0, 8) + "…");
      const base = await withCheckout(report.base, join(tmp, "base"), (dir) => {
        pending = pending.filter((t) => {
          if (existsSync(join(dir, t.file))) return true;
          t.baseStatus = "missing";
          t.reason = "Missing on baseline";
          return false;
        });
        return pending.length ? collect(dir, "baseline") : new Map();
      });
      for (const t of pending) {
        const match = base.get(key(t));
        t.baseStatus = match?.status ?? "missing";
        if (!match) t.reason = "Missing on baseline";
        else if (match.status === "skipped") t.reason = "Skipped on baseline";
        else if (match.status === "passed") t.verdict = "branch-only";
        else if (!t.error || !match.error) t.reason = "Missing failure message";
        else if (match.error === t.error) t.verdict = "also-on-base";
        else {
          t.reason = "Different failure on baseline";
          t.baseError = match.error;
        }
      }
    }
  } catch (error) {
    report.problems.push(error.message);
  }
  return report;
}
