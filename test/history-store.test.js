import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { clearRuns, historyLimit, loadRuns, saveRun } from "../src/history-store.js";

function setup(t) {
  const parent = mkdtempSync(join(tmpdir(), "wasitme-history-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  return join(parent, "history");
}

function run(index) {
  return { recordedAt: new Date(index).toISOString(), index };
}

test("history stores private records, prunes by timestamp and reads newest first", (t) => {
  const dir = setup(t);
  assert.deepEqual(loadRuns(dir), []);
  assert.equal(clearRuns(dir), 0);
  assert.equal(existsSync(dir), false);
  for (let i = historyLimit + 1; i >= 0; i--) saveRun(dir, run(i));
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  const files = readdirSync(dir);
  assert.equal(files.length, 100);
  assert.equal(statSync(join(dir, files[0])).mode & 0o777, 0o600);
  assert.deepEqual(loadRuns(dir), Array.from({ length: 100 }, (_, index) => run(101 - index)));
  assert.equal(clearRuns(dir), 100);
  assert.equal(clearRuns(dir), 0);
});

test("concurrent writers retain separate runs at the same timestamp", async (t) => {
  const dir = setup(t);
  const source = [
    "import { saveRun, loadRuns } from './src/history-store.js';",
    "const [dir, writer] = process.argv.slice(1);",
    "for (let i = 0; i < 10; i++) {",
    "  saveRun(dir, { recordedAt: new Date(0).toISOString(), writer, i });",
    "  loadRuns(dir);",
    "}",
  ].join("\n");
  const execute = promisify(execFile);
  await Promise.all(["a", "b", "c"].map((writer) =>
    execute(process.execPath, ["--input-type=module", "-e", source, dir, writer], { cwd: join(import.meta.dirname, "..") }),
  ));
  const records = loadRuns(dir);
  assert.equal(records.length, 30);
  assert.equal(new Set(records.map(({ writer, i }) => writer + i)).size, 30);
});

test("a corrupt record can be cleared while unrelated files, links and partial writes survive", (t) => {
  const dir = setup(t);
  for (let i = 0; i < 4; i++) saveRun(dir, run(i));
  const [bad, linked, hard, folder] = readdirSync(dir).map((name) => join(dir, name));
  const keep = join(dir, "keep.json");
  writeFileSync(keep, "unrelated");
  writeFileSync(bad + ".tmp", "in progress");
  for (const path of [linked, hard, folder]) rmSync(path);
  symlinkSync(keep, linked);
  linkSync(keep, hard);
  mkdirSync(folder);
  assert.equal(loadRuns(dir).length, 1);
  writeFileSync(bad, "{");
  assert.throws(() => loadRuns(dir), /Invalid JSON.*history clear/);
  assert.equal(clearRuns(dir), 1);
  assert.deepEqual(loadRuns(dir), []);
  for (const path of [linked, hard, folder, keep, bad + ".tmp"]) assert.ok(existsSync(path));
});

test("history rejects linked and non-private directories for every operation", (t) => {
  const real = setup(t);
  const linked = setup(t);
  saveRun(real, run(0));
  symlinkSync(real, linked);
  for (const dir of [linked, real]) {
    if (dir === real) chmodSync(real, 0o755);
    for (const action of [loadRuns, saveRun, clearRuns]) {
      assert.throws(() => action(dir, run(1)), /private WasItMe history directory/);
    }
  }
  chmodSync(real, 0o700);
  assert.deepEqual(loadRuns(real), [run(0)]);
});
