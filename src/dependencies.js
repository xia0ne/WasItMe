import {
  constants, cpSync, existsSync, lstatSync, readFileSync, realpathSync, symlinkSync,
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

// Linking whole third-party directories would let their peer imports resolve
// through the original node_modules. Clone files and rebuild the actual link graph.
function copyModules(root, checkout, source, destination, members) {
  const links = [];
  const modules = realpathSync(source);
  if (basename(modules) !== "node_modules") throw new Error("Unexpected node_modules link: " + source);
  cpSync(modules, destination, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
    filter(path, dest) {
      if (!lstatSync(path).isSymbolicLink()) return true;
      const target = realpathSync(path);
      let mapped;
      if (inside(modules, target)) {
        mapped = join(destination, relative(modules, target));
      } else if (inside(root, target)) {
        const rel = relative(root, target);
        if (!rel.split("/").includes("node_modules") && !members.has(target) &&
            ![...members].some((member) => inside(member, target))) {
          throw new Error("Unrecognized local workspace link: " + relative(root, path));
        }
        mapped = join(checkout, rel);
      } else if (target.includes("/node_modules/")) {
        // A separately installed tool can live outside this repository.
        mapped = target;
      } else {
        throw new Error("External local dependency link: " + path);
      }
      links.push([dest, mapped]);
      return false;
    },
  });
  for (const [dest, target] of links) symlinkSync(relative(dirname(dest), target), dest);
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
