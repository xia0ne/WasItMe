import {
  constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync,
  realpathSync, symlinkSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { workspaces } from "./workspace.js";

const manifests = [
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

// Linking whole third-party directories would let their peer imports resolve
// through the original node_modules. Use directory entries to avoid statting every file.
function copyModules(root, checkout, source, destination, members) {
  const modules = realpathSync(source);
  if (basename(modules) !== "node_modules") throw new Error("Unexpected node_modules link: " + source);
  function copyDirectory(from, to) {
    mkdirSync(to);
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const path = join(from, entry.name);
      const dest = join(to, entry.name);
      if (entry.isDirectory()) {
        copyDirectory(path, dest);
      } else if (entry.isSymbolicLink()) {
        const mapped = linkTarget(path, root, checkout, modules, destination, members);
        symlinkSync(relative(to, mapped) || ".", dest);
      } else if (entry.isFile()) {
        copyFileSync(path, dest, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
      } else {
        throw new Error("Unsupported dependency file: " + path);
      }
    }
  }
  copyDirectory(modules, destination);
}

export function dependencies(root, checkout, cwd) {
  const packages = workspaces(root);
  if (!isDeepStrictEqual(packages, workspaces(checkout))) {
    throw new Error("Workspace membership differs on the baseline.");
  }
  const members = packages && new Set(packages.map((pkg) => join(root, pkg.path)));
  const dirs = new Set(members);
  for (let dir = cwd; ; dir = dirname(dir)) {
    dirs.add(dir);
    if (dir === root) break;
    if (dir === dirname(dir)) throw new Error("Working directory outside the Git root.");
  }
  for (const dir of dirs) {
    const destination = join(checkout, relative(root, dir));
    for (const file of manifests) {
      const current = inputs(dir, file);
      if (!isDeepStrictEqual(current, inputs(destination, file))) {
        throw new Error(relative(root, join(dir, file)) +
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
  for (const dir of dirs) {
    const source = join(dir, "node_modules");
    if (!existsSync(source)) continue;
    const dest = join(checkout, relative(root, source));
    if (lstatSync(dest, { throwIfNoEntry: false })) {
      throw new Error("Baseline already contains " + relative(root, source));
    }
    if (members) copyModules(root, checkout, source, dest, members);
    else symlinkSync(source, dest, "junction");
  }
}
