import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { join, relative, resolve as absolute } from "node:path";
import { dependencies, IncompatibleCheckout } from "./dependencies.js";
import { openCache } from "./cache.js";

function git(...args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: "pipe",
    maxBuffer: 16 * 1024 * 1024,
  }).replace(/\n$/, "");
}

export function gitRoot() {
  return realpathSync(git("rev-parse", "--show-toplevel"));
}

export function gitCommonDir() {
  return realpathSync(git("rev-parse", "--git-common-dir"));
}

export function headCommit() {
  return resolve("HEAD");
}

function resolve(ref) {
  try {
    return git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}");
  } catch {
    return null;
  }
}

export function baselineInfo(ref) {
  if (ref) {
    const sha = resolve(ref);
    if (!sha)
      throw new Error("Cannot resolve --base " + ref + ". Fetch it or specify a local commit.");
    return { sha, ref };
  }
  for (const name of ["origin/HEAD", "origin/main", "main", "origin/master", "master"]) {
    const tip = resolve(name);
    if (tip) return { sha: git("merge-base", "HEAD", tip), ref: name };
  }
  throw new Error("No default Git baseline found. Provide --base <ref>.");
}

export function isHeadAncestor(sha) {
  try {
    git("merge-base", "--is-ancestor", sha, "HEAD");
    return true;
  } catch (error) {
    if (error.status === 1) return false;
    throw error;
  }
}

// A merge represents the point at which the change reached the selected branch.
export function firstParentHistory(base) {
  const head = headCommit();
  if (!head) throw new Error("Cannot resolve HEAD for --bisect.");
  if (base === head) return [base];
  const list = git("rev-list", "--first-parent", "--reverse", base + ".." + head);
  const commits = list.split("\n");
  if (!list || resolve(commits[0] + "^1") !== base) {
    throw new Error("--bisect requires a base on the first-parent history of HEAD. Check --base and fetch the history.");
  }
  return [base, ...commits];
}

export function commitDetails(sha) {
  const [subject, author] = git("show", "-s", "--no-notes", "--no-show-signature", "--format=%s%x00%an", sha).split("\0");
  return { sha, subject, author };
}

function diff(cwd, ...args) {
  return git(
    "-C", cwd,
    "--no-optional-locks",
    "--literal-pathspecs",
    "diff",
    "--no-relative",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--find-renames",
    ...args,
  );
}

export function changedFiles(sha) {
  const root = gitRoot();
  // Include both sides of moves so consumers of the old path are accounted for.
  const names = diff(root, "--no-renames", "--name-status", "-z", sha, "--").split("\0");
  const changes = new Map();
  for (let i = 0; names[i]; i += 2) changes.set(names[i + 1], names[i]);

  // A staged deletion can have an untracked replacement in the working tree.
  const other = git("-C", root, "ls-files", "--others", "--exclude-standard", "-z", "--");
  for (const file of other.split("\0")) {
    if (file) changes.set(file, "A");
  }
  const files = [...changes.keys()].sort();
  return { files, deleted: files.filter((file) => changes.get(file) === "D") };
}

function changedLines(cwd, sha, paths) {
  const patch = diff(cwd, "--unified=0", "--inter-hunk-context=0", sha, "--", ...paths);
  const lines = [];
  for (const match of patch.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(match[1]);
    const count = Number(match[2] ?? 1);
    if (count) lines.push([start, start + count - 1]);
  }
  return lines;
}

export function testChanges(sha, failures, cwd = process.cwd()) {
  const root = gitRoot();
  const files = new Set();
  for (const { file } of failures) {
    const path = relative(root, absolute(cwd, file));
    if (path !== ".." && !path.startsWith("../")) files.add(file);
  }
  const changes = new Map();
  if (!files.size) return changes;

  // Pathspecs would hide rename sources. Ask for names only, then diff the selected files.
  const names = diff(cwd, "--name-status", "-z", sha, "--").split("\0");
  const local = (path) => relative(cwd, join(root, path));
  for (let i = 0; names[i]; ) {
    const status = names[i++][0];
    const previousFile = status === "R" ? local(names[i++]) : undefined;
    const file = local(names[i++]);
    if (!files.delete(file)) continue;
    // An index deletion may leave an untracked replacement at the same path.
    if (status === "D") continue;
    if (previousFile) {
      changes.set(file, {
        status: "renamed",
        previousFile,
        changedLines: changedLines(cwd, sha, [previousFile, file]),
      });
    } else {
      changes.set(file, {
        status: status === "A" ? "added" : "modified",
        changedLines: changedLines(cwd, sha, [file]),
      });
    }
  }

  // Untracked files never appear in git diff, even though Vitest can collect them.
  if (!files.size) return changes;
  const other = git("-C", cwd, "--literal-pathspecs", "ls-files", "--others", "-z", "--", ...files);
  const untracked = new Set(other.split("\0"));
  for (const file of files) {
    if (untracked.has(file)) {
      const text = readFileSync(absolute(cwd, file), "utf8");
      const count = text ? text.replace(/\n$/, "").split("\n").length : 0;
      changes.set(file, { status: "added", changedLines: count ? [[1, count]] : [] });
    } else {
      changes.set(file, { status: "unchanged", changedLines: [] });
    }
  }
  return changes;
}

export function hasTestFile(checkout, dir, file) {
  const path = absolute(dir, file);
  if (!existsSync(path)) return false;
  const local = relative(checkout, realpathSync(path));
  return local !== ".." && !local.startsWith("../");
}

// Runners can collect in-source tests. Only overlay standalone test files.
export function applyTestFile(dir, file, runner, cwd = process.cwd()) {
  const parts = file.split("/");
  const jestTest = runner === "jest" && parts.includes("__tests__");
  if (
    parts.some((part) => /^(?:|\.|\.\.|\.git|node_modules)$/i.test(part)) ||
    !/\.[cm]?[jt]sx?$/.test(file) ||
    (!jestTest && !/\.(test|spec)\.[^.]+$/.test(file))
  ) {
    throw new Error("Expected a local standalone test file: " + file);
  }
  let source = cwd;
  let target = dir;
  const name = parts.pop();
  for (const part of parts) {
    source = join(source, part);
    target = join(target, part);
    if (!lstatSync(source).isDirectory()) throw new Error("Invalid test directory: " + source);
    const entry = lstatSync(target, { throwIfNoEntry: false });
    if (!entry) mkdirSync(target);
    else if (!entry.isDirectory()) throw new Error("Invalid baseline directory: " + target);
  }
  source = join(source, name);
  target = join(target, name);
  if (!lstatSync(source).isFile()) throw new Error("Invalid test file: " + file);
  const existing = lstatSync(target, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isFile()) throw new Error("Invalid baseline test file: " + file);
    unlinkSync(target);
  }
  copyFileSync(source, target, constants.COPYFILE_EXCL);
}

function canRegisterWorktree() {
  const common = gitCommonDir();
  const worktrees = join(common, "worktrees");
  try {
    accessSync(existsSync(worktrees) ? worktrees : common, constants.W_OK);
    return true;
  } catch (error) {
    if (["EACCES", "EPERM", "EROFS"].includes(error.code)) return false;
    throw error;
  }
}

// Agent sandboxes may allow reading Git objects but protect the project's .git directory.
function cloneBaseline(root, checkout, sha) {
  const env = { ...process.env };
  for (const key of git("rev-parse", "--local-env-vars").split("\n")) delete env[key];
  const options = { env, stdio: "pipe" };
  const args = ["clone", "--quiet", "--shared", "--no-checkout", "--", root, checkout];
  execFileSync("git", args, options);
  execFileSync("git", ["-C", checkout, "checkout", "--quiet", "--detach", sha], options);
}

export async function withCheckout(sha, checkout, callback, source = process.cwd(), options = {}) {
  const { measure = (stage, action) => action() } = options;
  let created = false;
  let registered;
  let cache;
  try {
    const { root, cwd } = measure("checkout", () => {
      const root = gitRoot();
      const subdir = relative(root, source);
      if (subdir === ".." || subdir.startsWith("../"))
        throw new Error("Working directory outside the Git root.");
      registered = canRegisterWorktree();
      if (registered) git("worktree", "add", "--quiet", "--detach", checkout, sha);
      else mkdirSync(checkout);
      created = true;
      if (!registered) cloneBaseline(root, checkout, sha);
      checkout = realpathSync(checkout);
      const cwd = join(checkout, subdir);
      if (!existsSync(cwd) || realpathSync(cwd) !== cwd)
        throw new IncompatibleCheckout("Package directory missing or linked on baseline.");
      return { root, cwd };
    });
    measure("dependencies", () => {
      dependencies(root, checkout, source, () => {
        // A bisect probe can claim the base's dependency tree only after its own
        // manifests and workspace layout pass the same compatibility checks.
        if (options.cacheDir) cache = openCache(options.cacheDir, root, checkout, options.cacheBase ?? sha);
        return cache;
      });
    });
    const result = await callback(cwd, cache?.stats, checkout);
    if (cache) measure("cache-save", cache.save);
    return result;
  } finally {
    if (created) {
      measure("cleanup", () => {
        try {
          if (registered) git("worktree", "remove", "--force", checkout);
          else rmSync(checkout, { recursive: true, force: true });
        } finally {
          cache?.close();
        }
      });
    }
  }
}
