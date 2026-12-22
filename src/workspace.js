import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";

function pnpmPatterns(text) {
  // Read only the top-level packages list. Reject other YAML expressions rather
  // than guessing which directories to treat as installed workspace packages.
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const index = lines.findIndex((line) => /^['"]?packages['"]?\s*:/.test(line));
  if (index < 0) return;
  const inline = lines[index].split(":").slice(1).join(":").replace(/\s+#.*$/, "").trim();
  const values = [];
  if (inline) {
    if (!/^\[.*\]$/.test(inline)) throw new Error("Unsupported pnpm workspace packages list.");
    const list = inline.slice(1, -1).trim();
    // A quoted path may itself contain commas, e.g. '{apps,packages}/*'.
    let quote;
    let start = 0;
    for (let i = 0; i < list.length; i++) {
      const char = list[i];
      if (char === quote) quote = undefined;
      else if (!quote && (char === "'" || char === '"')) quote = char;
      else if (!quote && char === ",") {
        values.push(list.slice(start, i));
        start = i + 1;
      }
    }
    if (quote) throw new Error("Unclosed quote in pnpm workspace packages list.");
    if (start < list.length) values.push(list.slice(start));
  } else {
    for (const line of lines.slice(index + 1)) {
      if (/^\s*(?:#|$)/.test(line)) continue;
      if (/^[^\s-]/.test(line)) break;
      const match = /^\s*-\s+(.+)$/.exec(line);
      if (!match) throw new Error("Unsupported pnpm workspace packages list.");
      values.push(match[1].replace(/\s+#.*$/, ""));
    }
  }
  return values.map((value) => value.trim().replace(/^(['"])(.*)\1$/, "$2"));
}

function expand(pattern) {
  if (typeof pattern !== "string") throw new Error("Expected a workspace directory pattern.");
  let paths = [""];
  for (const part of pattern.split(/(\{[^{}]*\})/)) {
    if (!part.includes("{") && !part.includes("}")) {
      paths = paths.map((path) => path + part);
      continue;
    }
    const choices = part.slice(1, -1).split(",");
    if (!/^\{[^{}]+\}$/.test(part) || choices.length < 2 || choices.includes("") ||
        paths.length * choices.length > 256) {
      throw new Error("Unsupported workspace directory pattern: " + pattern);
    }
    paths = paths.flatMap((path) => choices.map((choice) => path + choice));
  }
  return paths;
}

function pathspec(pattern) {
  const exclude = pattern.startsWith("!");
  const dir = pattern.replace(/^!/, "").replace(/^\.\//, "").replace(/\/+$/, "");
  if (!dir || dir.startsWith("/") || dir.split("/").includes("..") || /[{}'"\\]/.test(dir)) {
    throw new Error("Unsupported workspace directory pattern: " + pattern);
  }
  const prefix = exclude ? ":(exclude,glob)" : ":(glob)";
  return prefix + (dir === "." ? "" : dir + "/") + "package.json";
}

export function workspaces(root) {
  const yaml = join(root, "pnpm-workspace.yaml");
  const manifest = join(root, "package.json");
  const declared = existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf8")).workspaces;
  let patterns = declared?.packages ?? declared;
  if (existsSync(yaml)) patterns = pnpmPatterns(readFileSync(yaml, "utf8")) ?? patterns;
  if (!patterns) return;
  if (!Array.isArray(patterns)) throw new Error("Expected a workspace array in package.json.");
  const members = [];
  if (!patterns.length) return members;
  patterns = patterns.flatMap(expand);
  if (patterns.every((value) => value.startsWith("!"))) {
    throw new Error("Workspace list needs an inclusion pattern.");
  }
  // Use the same Git glob engine for tracked and new packages, on both revisions.
  const paths = execFileSync("git", [
    "-C", root, "ls-files", "--cached", "--others", "--exclude-standard", "-z", "--",
    ...patterns.map(pathspec), ":(exclude,glob)**/node_modules/**",
  ], { encoding: "utf8", stdio: "pipe" });
  for (const file of paths.split("\0")) {
    if (!file || file === "package.json") continue;
    const path = join(root, file);
    if (realpathSync(path) !== path) throw new Error("Linked workspace manifest: " + file);
    const { name } = JSON.parse(readFileSync(path, "utf8"));
    if (name !== undefined && typeof name !== "string") throw new Error("Invalid name in " + file);
    members.push({ path: dirname(file), name });
  }
  return members.sort((a, b) => a.path.localeCompare(b.path));
}

export function findGitRoot() {
  let root = process.cwd();
  while (!existsSync(join(root, ".git"))) {
    if (root === dirname(root)) return;
    root = dirname(root);
  }
  return root;
}

export function selectWorkspace(selector) {
  const cwd = process.cwd();
  const root = findGitRoot();
  if (!root) {
    if (selector === undefined) return;
    throw new Error("--workspace requires a Git working tree.");
  }
  if (selector === undefined && (root === cwd || !existsSync(join(cwd, "package.json")))) return;
  const members = workspaces(root) ?? [];
  const path = selector === undefined
    ? relative(root, cwd)
    : selector.replace(/^\.\//, "").replace(/\/+$/, "");
  const matches = members.filter((pkg) =>
    pkg.path === path || (selector !== undefined && pkg.name === selector),
  );
  if (!matches.length && selector === undefined) return;
  if (!matches.length) throw new Error("Unknown workspace: " + selector);
  if (matches.length > 1) throw new Error("Ambiguous workspace: " + selector + ". Use its path.");
  const [member] = matches;
  return { ...member, cwd: relative(cwd, join(root, member.path)) || "." };
}
