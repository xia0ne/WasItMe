import { linkSync, lstatSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { filename, validateConfig } from "./config.js";
import { gitRoot } from "./git.js";
import { clean } from "./report.js";
import { detectRunners } from "./run.js";
import { terminalSession } from "./terminal.js";
import { workspaces } from "./workspace.js";

const help = `wasitme init [--yes] [--dry-run] [--json]
  [--runner vitest|jest|playwright] [--base ref] [--fail-on list]
  [--retries N] [--base-retries N] [--retry-workers auto|N] [--timeout seconds]

Create wasitme.config.json at the Git root. Existing files are protected.
Use --dry-run to preview, --yes to accept defaults, or --json for automation.
In a terminal, init prompts for missing settings before writing.`;

function candidates(root) {
  const names = detectRunners(root);
  if (names.length) return names;
  const members = workspaces(root) ?? [];
  return [...new Set(members.flatMap(member => detectRunners(join(root, member.path))))];
}

function settings(values) {
  const config = { retries: 1, baseRetries: 0, failOn: "any" };
  for (const key of ["runner", "base", "fail-on", "retries", "base-retries", "retry-workers", "timeout"]) {
    const value = values[key];
    if (value === undefined) continue;
    const field = key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    const numeric = ["retries", "baseRetries", "timeout", "retryWorkers"].includes(field);
    config[field] = numeric && /^(0|[1-9]\d*)$/.test(value) ? Number(value) : value;
  }
  validateConfig(config);
  return config;
}

async function wizard(values, names, path) {
  return terminalSession(async ask => {
    console.log("WasItMe · Project defaults for " + clean(path));
    if (names.length) console.log("Detected · " + names.join(", "));
    for (const [key, label, fallback] of [
      ["runner", "Runner (vitest, jest, playwright)", names.length === 1 ? names[0] : ""],
      ["base", "Exact base (blank for automatic merge base)", ""],
      ["retries", "Retries (1–5)", "1"],
      ["fail-on", "Fail on (any or comma-separated verdicts)", "any"],
    ]) {
      if (values[key] !== undefined) continue;
      while (true) {
        const reply = await ask(label + (fallback ? " [" + fallback + "]" : "") + ": ");
        if (reply === undefined) return;
        if (!reply && key === "base") break;
        try {
          settings({ [key]: reply || fallback });
          values[key] = reply || fallback;
          break;
        } catch (error) {
          console.error(clean(error.message));
        }
      }
    }
    const config = settings(values);
    console.log(JSON.stringify(config, null, 2));
    const answer = await ask("Create " + filename + "? [Y/n] ");
    if (answer !== undefined && /^(?:y|yes)?$/i.test(answer)) return config;
  });
}

function createConfig(root, path, config) {
  // Publish complete JSON exclusively, even when two init commands race.
  const temp = mkdtempSync(join(root, ".wasitme-init-"));
  try {
    const source = join(temp, filename);
    writeFileSync(source, JSON.stringify(config, null, 2) + "\n");
    linkSync(source, path);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export async function init(args) {
  const json = args.includes("--json");
  try {
    const { values } = parseArgs({ args, options: {
      help: { type: "boolean", short: "h" }, json: { type: "boolean" },
      yes: { type: "boolean", short: "y" }, "dry-run": { type: "boolean" },
      runner: { type: "string" }, base: { type: "string" }, "fail-on": { type: "string" },
      retries: { type: "string" }, "base-retries": { type: "string" },
      "retry-workers": { type: "string" }, timeout: { type: "string" },
    } });
    if (values.help) return console.log(help);
    const root = gitRoot();
    const path = join(root, filename);
    const preview = values["dry-run"];
    if (!preview && lstatSync(path, { throwIfNoEntry: false })) {
      throw new Error(path + " already exists. Use --dry-run to preview new settings.");
    }
    let config = settings(values);
    const names = config.runner ? [] : candidates(root);
    const prompt = !preview && !json && !values.yes && process.stdin.isTTY && process.stdout.isTTY;
    if (prompt) {
      config = await wizard(values, names, path);
      if (!config) {
        console.log("Setup cancelled.");
        return { exitCode: 0, written: false };
      }
    } else if (!config.runner) {
      if (names.length !== 1) {
        const reason = names.length ? "Multiple runners detected: " + names.join(", ") : "No runner detected";
        throw new Error(reason + ". Specify --runner vitest, jest or playwright.");
      }
      config.runner = names[0];
    }
    if (!preview) createConfig(root, path, config);
    const result = { schemaVersion: 1, exitCode: 0, path, written: !preview, config };
    if (json) console.log(JSON.stringify(result, null, 2));
    else if (preview) console.log(JSON.stringify(config, null, 2));
    else console.log("Created " + clean(path) + " · " + config.runner + "\nRun wasitme doctor to check the project.");
    return result;
  } catch (error) {
    const result = { schemaVersion: 1, exitCode: 2, written: false, error: error.message };
    if (json) console.log(JSON.stringify(result, null, 2));
    else console.error("WasItMe: " + clean(error.message));
    return result;
  }
}
