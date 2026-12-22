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
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { dirname, join, relative } from "node:path";

function git(...args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: "pipe",
    maxBuffer: 16 * 1024 * 1024,
  }).replace(/\n$/, "");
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

function diff(...args) {
  return git(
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

function changedLines(sha, paths) {
  const patch = diff("--unified=0", "--inter-hunk-context=0", sha, "--", ...paths);
  const lines = [];
  for (const match of patch.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(match[1]);
    const count = Number(match[2] ?? 1);
    if (count) lines.push([start, start + count - 1]);
  }
  return lines;
}

export function testChanges(sha, failures) {
  const root = realpathSync(git("rev-parse", "--show-toplevel"));
  const files = new Set();
  for (const { file } of failures) {
    const path = relative(root, file);
    if (path !== ".." && !path.startsWith("../")) files.add(file);
  }
  const changes = new Map();
  if (!files.size) return changes;

  // Pathspecs would hide rename sources. Ask for names only, then diff the selected files.
  const names = diff("--name-status", "-z", sha, "--").split("\0");
  const local = (path) => relative(process.cwd(), join(root, path));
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
        changedLines: changedLines(sha, [previousFile, file]),
      });
    } else {
      changes.set(file, {
        status: status === "A" ? "added" : "modified",
        changedLines: changedLines(sha, [file]),
      });
    }
  }

  // Untracked files never appear in git diff, even though Vitest can collect them.
  if (!files.size) return changes;
  const other = git("--literal-pathspecs", "ls-files", "--others", "-z", "--", ...files);
  const untracked = new Set(other.split("\0"));
  for (const file of files) {
    if (untracked.has(file)) {
      const text = readFileSync(file, "utf8");
      const count = text ? text.replace(/\n$/, "").split("\n").length : 0;
      changes.set(file, { status: "added", changedLines: count ? [[1, count]] : [] });
    } else {
      changes.set(file, { status: "unchanged", changedLines: [] });
    }
  }
  return changes;
}

const manifests = [
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "npm-shrinkwrap.json",
];

function inputs(dir, file) {
  const path = join(dir, file);
  if (!existsSync(path)) return null;
  const bytes = readFileSync(path);
  if (file === "pnpm-workspace.yaml" && /^\s*['"]?packages['"]?\s*:/m.test(bytes.toString())) {
    throw new Error("Cannot reuse pnpm workspace links across checkouts.");
  }
  if (file !== "package.json") return bytes;
  const pkg = JSON.parse(bytes);
  // Linked packages would resolve back into the working tree, even from the baseline.
  if (
    pkg.workspaces ||
    ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].some((field) =>
      Object.values(pkg[field] ?? {}).some((spec) => /^(workspace|file|link|portal):/.test(spec)),
    )
  ) {
    throw new Error("Cannot reuse workspace or local dependency links across checkouts.");
  }
  for (const key of [
    "description",
    "author",
    "keywords",
    "homepage",
    "repository",
    "bugs",
    "license",
  ])
    delete pkg[key];
  return pkg;
}

// Share installed dependencies only across identical dependency inputs. Never install packages.
function dependencies(root, checkout) {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    const destination = join(checkout, relative(root, dir));
    for (const file of manifests) {
      if (!isDeepStrictEqual(inputs(dir, file), inputs(destination, file))) {
        throw new Error(
          relative(root, join(dir, file)) +
            " differs on the baseline. Cannot safely reuse dependencies.",
        );
      }
    }
    const modules = join(dir, "node_modules");
    if (existsSync(modules)) symlinkSync(modules, join(destination, "node_modules"), "junction");
    if (dir === root) return;
    if (dir === dirname(dir)) throw new Error("Working directory outside the Git root.");
  }
}

// Runners can collect in-source tests. Only overlay standalone test files.
export function applyTestFile(dir, file, runner) {
  const parts = file.split("/");
  const jestTest = runner === "jest" && parts.includes("__tests__");
  if (
    parts.some((part) => /^(?:|\.|\.\.|\.git|node_modules)$/i.test(part)) ||
    !/\.[cm]?[jt]sx?$/.test(file) ||
    (!jestTest && !/\.(test|spec)\.[^.]+$/.test(file))
  ) {
    throw new Error("Expected a local standalone test file: " + file);
  }
  let source = process.cwd();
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
  const common = git("rev-parse", "--git-common-dir");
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

export async function withCheckout(sha, checkout, callback) {
  const root = realpathSync(git("rev-parse", "--show-toplevel"));
  const subdir = relative(root, process.cwd());
  if (subdir === ".." || subdir.startsWith("../"))
    throw new Error("Working directory outside the Git root.");
  const registered = canRegisterWorktree();
  if (registered) git("worktree", "add", "--quiet", "--detach", checkout, sha);
  else mkdirSync(checkout);
  try {
    if (!registered) cloneBaseline(root, checkout, sha);
    checkout = realpathSync(checkout);
    const cwd = join(checkout, subdir);
    if (!existsSync(cwd) || realpathSync(cwd) !== cwd)
      throw new Error("Package directory missing or linked on baseline.");
    dependencies(root, checkout);
    return await callback(cwd);
  } finally {
    if (registered) git("worktree", "remove", "--force", checkout);
    else rmSync(checkout, { recursive: true, force: true });
  }
}
