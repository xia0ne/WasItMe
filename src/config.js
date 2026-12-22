import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findGitRoot } from "./workspace.js";

const filename = "wasitme.config.json";
const fields = new Set(["runner", "base", "retries", "baseRetries", "timeout", "failOn"]);

export function projectDefaults(values, program) {
  const root = findGitRoot();
  if (!root || values["no-config"]) return;
  let config;
  try {
    config = JSON.parse(readFileSync(join(root, filename), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw new Error(filename + ": " + error.message);
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error(filename + " must be a JSON object.");
  }
  for (const [key, value] of Object.entries(config)) {
    if (!fields.has(key)) throw new Error(filename + ": unknown option " + key);
    if (["retries", "baseRetries", "timeout"].includes(key)) {
      if (!Number.isInteger(value)) throw new Error(filename + ": expected an integer for " + key);
    } else if (typeof value !== "string" || !value.trim()) {
      throw new Error(filename + ": expected a nonempty string for " + key);
    }
  }
  if (program !== "jest" && program !== "vitest") values.runner ??= config.runner;
  values.base ??= config.base;
  if (config.retries !== undefined) values.retries ??= String(config.retries);
  if (config.baseRetries !== undefined) values["base-retries"] ??= String(config.baseRetries);
  if (config.timeout !== undefined) values.timeout ??= String(config.timeout);
  if (!values["verify-fix"]) values["fail-on"] ??= config.failOn;
}
