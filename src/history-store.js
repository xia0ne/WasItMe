import { randomBytes } from "node:crypto";
import {
  constants, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";

export const historyLimit = 100;
const filename = /^run-\d{17}-[a-f0-9]{32}\.json$/;

function privateDirectory(directory) {
  const stat = lstatSync(directory, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
    throw new Error("Expected a private WasItMe history directory: " + directory);
  }
  return true;
}

function records(directory) {
  if (!privateDirectory(directory)) return [];
  const paths = [];
  for (const name of readdirSync(directory)) {
    if (!filename.test(name)) continue;
    const path = join(directory, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat?.isFile() && stat.uid === process.getuid() && stat.nlink === 1) paths.push(path);
  }
  return paths.sort().reverse();
}

function removeRecords(paths) {
  let removed = 0;
  for (const path of paths) {
    try {
      unlinkSync(path);
      removed++;
    } catch (error) {
      // A concurrent clear or retention pass may have already removed this run.
      if (error.code !== "ENOENT") throw error;
    }
  }
  return removed;
}

export function saveRun(directory, run) {
  const stamp = new Date(run.recordedAt).toISOString().replace(/\D/g, "");
  const path = join(directory, "run-" + stamp + "-" + randomBytes(16).toString("hex") + ".json");
  const temp = path + ".tmp";
  try {
    mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST" || !privateDirectory(directory)) throw error;
  }
  // Publish only complete records. Readers and clear ignore in-flight writes.
  try {
    writeFileSync(temp, JSON.stringify(run) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(temp, path);
  } catch (error) {
    if (error.code !== "EEXIST") rmSync(temp, { force: true });
    throw error;
  }
  removeRecords(records(directory).slice(historyLimit));
}

export function loadRuns(directory) {
  const runs = [];
  for (const path of records(directory).slice(0, historyLimit)) {
    try {
      const text = readFileSync(path, { encoding: "utf8", flag: constants.O_RDONLY | constants.O_NOFOLLOW });
      runs.push(JSON.parse(text));
    } catch (error) {
      if (error.code === "ENOENT") continue;
      if (error instanceof SyntaxError) {
        throw new Error("Invalid JSON in " + path + ". Repair the file or run wasitme history clear.", { cause: error });
      }
      throw error;
    }
  }
  return runs;
}

export function clearRuns(directory) {
  return removeRecords(records(directory));
}
