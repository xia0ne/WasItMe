import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { baselineInfo, gitRoot } from "./git.js";
import { checkDependencies } from "./dependencies.js";
import { findRunner, selectRunner } from "./run.js";
import { selectWorkspace } from "./workspace.js";
import pkg from "../package.json" with { type: "json" };

function inspectProject(root, values, check) {
  check("baseline", () => {
    const { ref, sha } = baselineInfo(values.base);
    return ref + " @ " + sha;
  });
  const cwd = check("directory", () => {
    const workspace = selectWorkspace(values.workspace?.[0]);
    return join(process.cwd(), workspace?.cwd ?? ".");
  });
  if (!cwd) return;
  check("runner", () => {
    const runner = selectRunner([], values.runner, cwd);
    return runner.label + " · " + findRunner(cwd, runner);
  });
  check("dependencies", () => {
    const { members } = checkDependencies(root, cwd);
    return members ? members.size + " workspace packages checked" : "Single package checked";
  });
}

export function doctor(options, json, error) {
  const checks = [];
  function check(name, inspect) {
    try {
      const message = inspect();
      checks.push({ name, ok: true, message });
      return message;
    } catch (issue) {
      checks.push({ name, ok: false, message: issue.message });
    }
  }

  check("runtime", () => {
    const [major, minor] = process.versions.node.split(".").map(Number);
    if (major < 22 || (major === 22 && minor < 12)) throw new Error("Requires Node.js " + pkg.engines.node);
    if (!["darwin", "linux"].includes(process.platform)) throw new Error("Requires macOS or Linux.");
    return "Node.js " + process.version + " on " + process.platform;
  });
  const root = check("git", gitRoot);
  if (error) {
    checks.push({ name: "configuration", ok: false, message: error.message });
  } else {
    const { values, config } = options;
    const source = values["no-config"] ? "Ignored by --no-config" : config ?? "Built-in defaults";
    checks.push({ name: "configuration", ok: true, message: source });
    if (root) inspectProject(root, values, check);
  }
  const report = { version: pkg.version, checks, exitCode: checks.every((item) => item.ok) ? 0 : 2 };
  if (json) console.log(JSON.stringify(report, null, 2));
  else {
    console.log("WasItMe " + pkg.version + " · doctor");
    for (const { name, ok, message } of checks) {
      const detail = stripVTControlCharacters(message).replace(/\p{Cc}+/gu, " ").trim();
      console.log((ok ? "OK    " : "FAIL  ") + name + "  " + detail);
    }
  }
  return report;
}
