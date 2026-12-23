import { realpathSync } from "node:fs";
import { relative, resolve } from "node:path";
import { actionInputError, main } from "../src/cli.js";
import { prepareComment } from "../src/pr-comment.js";

function input(name) {
  return process.env["INPUT_" + name.toUpperCase()]?.trim();
}

function argumentsFromInputs() {
  const args = ["--github"];
  for (const name of ["base", "runner", "workspace", "retries", "base-retries", "timeout", "fail-on",
    "html", "previous", "save-json", "retry-workers"]) {
    const value = input(name);
    if (value) args.push("--" + name + "=" + value);
  }
  for (const name of ["changed", "bisect", "verify-fix", "apply-tests-to-base", "timings", "diagnose", "cache", "no-config"]) {
    const value = input(name);
    if (value === "true") args.push("--" + name);
    else if (value && value !== "false") throw new Error(name + " expects true or false.");
  }
  const command = input("command");
  if (command) {
    const argv = JSON.parse(command);
    if (!Array.isArray(argv) || !argv.length || !argv.every((arg) => typeof arg === "string")) {
      throw new Error("command expects a nonempty JSON array of strings.");
    }
    args.push("--", ...argv);
  }
  return args;
}

async function runAction() {
  let args;
  let publish;
  const token = input("github-token");
  delete process.env["INPUT_GITHUB-TOKEN"];
  try {
    const comment = input("pr-comment");
    if (comment === "true") publish = prepareComment(token);
    else if (comment && comment !== "false") throw new Error("pr-comment expects true or false.");
    const root = realpathSync(process.env.GITHUB_WORKSPACE);
    const dir = realpathSync(resolve(root, input("working-directory") || "."));
    const path = relative(root, dir);
    if (path === ".." || path.startsWith("../")) {
      throw new Error("working-directory must be inside the checkout.");
    }
    process.chdir(dir);
    args = argumentsFromInputs();
  } catch (error) {
    return actionInputError(error);
  }
  return main(args, publish);
}

try {
  const report = await runAction();
  process.exitCode = report.exitCode;
} catch (error) {
  console.error("WasItMe: " + error.message.replace(/[\r\n]/g, " "));
  process.exitCode = 2;
}
