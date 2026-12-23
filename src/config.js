import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findGitRoot } from "./workspace.js";
import schema from "../docs/config.schema.json" with { type: "json" };

export const filename = "wasitme.config.json";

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
  validateConfig(config);
  if (!schema.properties.runner.enum.includes(program)) values.runner ??= config.runner;
  values.base ??= config.base;
  if (config.retries !== undefined) values.retries ??= String(config.retries);
  if (config.retryWorkers !== undefined) values["retry-workers"] ??= String(config.retryWorkers);
  if (config.baseRetries !== undefined) values["base-retries"] ??= String(config.baseRetries);
  if (config.timeout !== undefined) values.timeout ??= String(config.timeout);
  if (!values["verify-fix"]) values["fail-on"] ??= config.failOn;
  return filename;
}

export function validateConfig(config) {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error(filename + " must be a JSON object.");
  }
  for (const [key, value] of Object.entries(config)) {
    if (!Object.hasOwn(schema.properties, key)) throw new Error(filename + ": unknown option " + key);
    const field = schema.properties[key];
    if (key === "retryWorkers") {
      if (value !== "auto" && (!Number.isSafeInteger(value) || value < 1)) {
        throw new Error(filename + ": retryWorkers requires auto or a positive integer.");
      }
    } else if (field.type === "integer") {
      if (!Number.isInteger(value) || value < field.minimum || value > field.maximum) {
        throw new Error(filename + ": " + key + " must be an integer from " + field.minimum + " to " + field.maximum);
      }
    } else if (typeof value !== "string" || (field.enum && !field.enum.includes(value)) ||
        (field.pattern && !new RegExp(field.pattern, "u").test(value))) {
      throw new Error(filename + ": invalid " + key + ". " + (field.description ?? "Expected a schema path."));
    }
  }
}
