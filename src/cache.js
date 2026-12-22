import { createHash } from "node:crypto";
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync,
  rmSync, writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";

function key(path) {
  return createHash("sha256").update(path).digest("hex");
}

// Claim a complete entry by rename. Concurrent runs get separate trees and the
// first one to publish wins. No cache directory is shared with a running test.
export function openCache(parent, root, checkout, sha) {
  const dir = join(parent, "wasitme-v1-" + process.getuid());
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
    throw new Error("Expected a private WasItMe cache directory: " + dir);
  }
  const slot = join(dir, key(root));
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
