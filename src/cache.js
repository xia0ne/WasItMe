import { createHash } from "node:crypto";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync,
  rmSync, writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";

function key(path) {
  return createHash("sha256").update(path).digest("hex");
}

function cacheSlot(parent, root, create) {
  const dir = join(parent, "wasitme-v1-" + process.getuid());
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
    throw new Error("Expected a private WasItMe cache directory: " + dir);
  }
  return join(dir, key(root));
}

export function manageCache(parent, root, command) {
  if (!root) throw new Error("Cache commands require a Git working tree.");
  const slot = cacheSlot(parent, root, false);
  const empty = "No saved workspace cache for this repository.";
  if (!slot || !lstatSync(slot, { throwIfNoEntry: false })?.isDirectory()) return empty;
  try {
    if (command === "clear") {
      // Detach just this entry before deleting so a concurrent run cannot claim part of it.
      const temp = mkdtempSync(join(dirname(slot), "clear-"));
      try {
        renameSync(slot, join(temp, "saved"));
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
      return "Cleared workspace cache for this repository.";
    }
    let bytes = 0;
    let files = 0;
    function count(dir) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) count(path);
        else if (dir !== slot && entry.isFile()) {
          bytes += lstatSync(path).size;
          files++;
        }
      }
    }
    count(slot);
    return "Workspace cache  " + files + (files === 1 ? " file" : " files") + " · " + bytes + " bytes";
  } catch (error) {
    // Another comparison may have moved the entry into its private checkout.
    if (error.code === "ENOENT" && !existsSync(slot)) return empty;
    throw error;
  }
}

// Claim a complete entry by rename. Concurrent runs get separate trees and the
// first one to publish wins. No cache directory is shared with a running test.
export function openCache(parent, root, checkout, sha) {
  const slot = cacheSlot(parent, root, true);
  const temp = mkdtempSync(join(dirname(checkout), "cache-"));
  const previous = join(temp, "previous");
  const next = join(temp, "next");
  const trees = [];
  const stats = { reusedFiles: 0, copiedFiles: 0 };
  let hit = false;

  function close() {
    rmSync(temp, { recursive: true, force: true });
  }

  try {
    try {
      renameSync(slot, previous);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const marker = join(previous, "commit");
    hit = !!lstatSync(previous, { throwIfNoEntry: false })?.isDirectory() &&
      !!lstatSync(marker, { throwIfNoEntry: false })?.isFile() && readFileSync(marker, "utf8") === sha;
    mkdirSync(next);
    writeFileSync(join(next, "commit"), sha);
  } catch (error) {
    close();
    throw error;
  }

  function restore(dest) {
    const id = key(relative(checkout, dest));
    trees.push({ dest, id });
    const tree = join(previous, id);
    if (!hit || !lstatSync(tree, { throwIfNoEntry: false })?.isDirectory()) return false;
    renameSync(tree, dest);
    return true;
  }

  function save() {
    for (const { dest, id } of trees) {
      if (existsSync(dest) && realpathSync(dest) === dest && lstatSync(dest).isDirectory()) {
        renameSync(dest, join(next, id));
      }
    }
    if (!trees.length) return;
    try {
      renameSync(next, slot);
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error;
    }
  }
  return { restore, save, close, stats };
}
