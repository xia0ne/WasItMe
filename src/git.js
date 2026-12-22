import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { dirname, join, relative } from "node:path";

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: "pipe" }).trim();
}

function resolve(ref) {
  try {
    return git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}");
  } catch {
    return null;
  }
}

export function baseline(ref) {
  if (ref) {
    const sha = resolve(ref);
    if (!sha)
      throw new Error("Cannot resolve --base " + ref + ". Fetch it or specify a local commit.");
    return sha;
  }
  for (const name of ["origin/HEAD", "origin/main", "main", "origin/master", "master"]) {
    const tip = resolve(name);
    if (tip) return git("merge-base", "HEAD", tip);
  }
  throw new Error("No default Git baseline found. Provide --base <ref>.");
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

export async function withCheckout(sha, checkout, callback) {
  const root = realpathSync(git("rev-parse", "--show-toplevel"));
  const subdir = relative(root, process.cwd());
  if (subdir === ".." || subdir.startsWith("../"))
    throw new Error("Working directory outside the Git root.");
  git("worktree", "add", "--quiet", "--detach", checkout, sha);
  try {
    checkout = realpathSync(checkout);
    const cwd = join(checkout, subdir);
    if (!existsSync(cwd) || realpathSync(cwd) !== cwd)
      throw new Error("Package directory missing or linked on baseline.");
    dependencies(root, checkout);
    return await callback(cwd);
  } finally {
    git("worktree", "remove", "--force", checkout);
  }
}
