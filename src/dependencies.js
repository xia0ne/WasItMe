import {
  constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync,
  realpathSync, rmSync, symlinkSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { workspaces } from "./workspace.js";

export class IncompatibleCheckout extends Error {}

export const manifests = [
  "package.json", "package-lock.json", "pnpm-lock.yaml", "pnpm-workspace.yaml",
  "yarn.lock", "bun.lock", "bun.lockb", "npm-shrinkwrap.json",
];

function inputs(dir, file) {
  const path = join(dir, file);
  if (!existsSync(path)) return null;
  const bytes = readFileSync(path);
  if (file !== "package.json") return bytes;
  const pkg = JSON.parse(bytes);
  for (const key of [
    "description", "author", "keywords", "homepage", "repository", "bugs", "license",
  ]) delete pkg[key];
  return pkg;
}

function checkLocalLinks(root, dir, pkg, members) {
  for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
      if (!/^(workspace|file|link|portal):/.test(spec)) continue;
      if (!members || !spec.startsWith("workspace:")) {
        throw new Error("Cannot reuse local dependency " + name + " across checkouts.");
      }
      // Injected copies in the pnpm store would contain current source even on the base.
      let parent = dir;
      while (parent !== root && !existsSync(join(parent, "node_modules", name))) {
        parent = dirname(parent);
      }
      const link = join(parent, "node_modules", name);
      if (!existsSync(link) || !members.has(realpathSync(link))) {
        const location = relative(root, dir) || ".";
        throw new Error("Expected an installed workspace link for " + name + " in " + location);
      }
    }
  }
}

function inside(root, path) {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith("../");
}

function linkTarget(path, root, checkout, modules, destination, members) {
  const target = realpathSync(path);
  if (inside(modules, target)) return join(destination, relative(modules, target));
  if (inside(root, target)) {
    const rel = relative(root, target);
    if (!rel.split("/").includes("node_modules") && !members.has(target) &&
        ![...members].some((member) => inside(member, target))) {
      throw new Error("Unrecognized local workspace link: " + relative(root, path));
    }
    return join(checkout, rel);
  }
  // A separately installed tool can live outside this repository.
  if (target.includes("/node_modules/")) return target;
  throw new Error("External local dependency link: " + path);
}

// Both installations and files written by a previous test can change without a
// lockfile change. Compare bytes and permissions, bounding memory for large binaries.
function unchanged(path, dest) {
  const current = lstatSync(path);
  const cached = lstatSync(dest);
  return cached.nlink === 1 && current.mode === cached.mode && current.size === cached.size &&
    current.size <= 2 * 1024 * 1024 && readFileSync(path).equals(readFileSync(dest));
}

// Linking whole third-party directories would let their peer imports resolve
// through the original node_modules. Use directory entries to avoid statting every file.
function copyModules(root, checkout, source, destination, members, cache) {
  const modules = realpathSync(source);
  if (basename(modules) !== "node_modules") throw new Error("Unexpected node_modules link: " + source);
  function copyDirectory(from, to, restored) {
    if (!restored) mkdirSync(to);
    const stale = restored && new Map(
      readdirSync(to, { withFileTypes: true }).map((entry) => [entry.name, entry]),
    );
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const path = join(from, entry.name);
      const dest = join(to, entry.name);
      const old = stale && stale.get(entry.name);
      if (old) {
        stale.delete(entry.name);
        if (entry.isDirectory() && old.isDirectory()) {
          copyDirectory(path, dest, true);
          continue;
        }
        if (entry.isFile() && old.isFile() && unchanged(path, dest)) {
          cache.stats.reusedFiles++;
          continue;
        }
        rmSync(dest, { recursive: true });
      }
      if (entry.isDirectory()) {
        copyDirectory(path, dest, false);
      } else if (entry.isSymbolicLink()) {
        const mapped = linkTarget(path, root, checkout, modules, destination, members);
        symlinkSync(relative(to, mapped) || ".", dest);
      } else if (entry.isFile()) {
        copyFileSync(path, dest, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
        if (cache) cache.stats.copiedFiles++;
      } else {
        throw new Error("Unsupported dependency file: " + path);
      }
    }
    if (stale) {
      for (const name of stale.keys()) rmSync(join(to, name), { recursive: true });
    }
  }
  copyDirectory(modules, destination, cache?.restore(destination));
}

export function checkDependencies(root, cwd, checkout) {
  const packages = workspaces(root);
  if (checkout && !isDeepStrictEqual(packages, workspaces(checkout))) {
    throw new IncompatibleCheckout("Workspace membership differs on the baseline.");
  }
  const members = packages && new Set(packages.map((pkg) => join(root, pkg.path)));
  const dirs = new Set();
  // Each imported package resolves dependencies through its own ancestor chain.
  for (const start of [cwd, ...(members ?? [])]) {
    for (let dir = start; !dirs.has(dir); dir = dirname(dir)) {
      dirs.add(dir);
      if (dir === root) break;
      if (dir === dirname(dir)) throw new Error("Working directory outside the Git root.");
    }
  }
  for (const dir of dirs) {
    const destination = checkout && join(checkout, relative(root, dir));
    for (const file of manifests) {
      if (!checkout && file !== "package.json" && file !== "pnpm-workspace.yaml") continue;
      const current = inputs(dir, file);
      if (destination && !isDeepStrictEqual(current, inputs(destination, file))) {
        throw new IncompatibleCheckout(relative(root, join(dir, file)) +
          " differs on the baseline. Cannot safely reuse dependencies.");
      }
      if (file === "package.json" && current) {
        if (dir !== root && current.workspaces) throw new Error("Nested workspace root: " + dir);
        checkLocalLinks(root, dir, current, members);
      }
      if (file === "pnpm-workspace.yaml" && dir !== root && current) {
        throw new Error("Nested pnpm workspace root: " + dir);
      }
    }
  }
  return { dirs, members };
}

export function dependencies(root, checkout, cwd, createCache) {
  const { dirs, members } = checkDependencies(root, cwd, checkout);
  let cache;
  for (const dir of dirs) {
    const source = join(dir, "node_modules");
    if (!existsSync(source)) continue;
    const dest = join(checkout, relative(root, source));
    if (lstatSync(dest, { throwIfNoEntry: false })) {
      throw new IncompatibleCheckout("Baseline already contains " + relative(root, source));
    }
    if (members) {
      cache ??= createCache?.();
      copyModules(root, checkout, source, dest, members, cache);
    } else {
      symlinkSync(source, dest, "junction");
    }
  }
}
