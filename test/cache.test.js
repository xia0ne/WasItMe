import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync,
  unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cli } from "../scripts/fixture.js";
import { workspaceFixture } from "../scripts/workspace-fixture.js";
import { withCheckout } from "../src/git.js";

function setup(t, manager) {
  const original = process.cwd();
  const repo = workspaceFixture(manager);
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "wasitme-cache-test-")));
  t.after(() => {
    process.chdir(original);
    repo.cleanup();
    rmSync(temp, { recursive: true, force: true });
  });
  process.chdir(repo.cwd);
  const sha = repo.git("rev-parse", "HEAD");
  const check = (name, callback, ref = sha) =>
    withCheckout(ref, join(temp, name), callback, repo.cwd, { cacheDir: temp });
  repo.write("node_modules/unchanged", "same");
  return { repo, temp, check };
}

test("warm runs check installed bytes, remove leftovers and rebuild links inside a fresh checkout", async (t) => {
  const { repo, check } = setup(t, "npm");
  repo.write("node_modules/mutable", "one");
  repo.write("node_modules/installed", "old");
  repo.write("node_modules/removed", "old");
  await check("first", (dir, cache) => {
    assert.deepEqual(cache, { reusedFiles: 0, copiedFiles: 4 });
    writeFileSync(join(dir, "node_modules/mutable"), "two");
    writeFileSync(join(dir, "extra.test.js"), "leftover");
    mkdirSync(join(dir, "node_modules/extra"));
    symlinkSync(repo.cwd, join(dir, "node_modules/replace"));
  });
  repo.write("node_modules/installed", "new");
  unlinkSync("node_modules/removed");
  mkdirSync("node_modules/replace");
  repo.write("node_modules/replace/index.js", "new");
  await check("second", (dir, cache) => {
    assert.deepEqual(cache, { reusedFiles: 1, copiedFiles: 3 });
    const modules = join(dir, "node_modules");
    assert.equal(realpathSync(join(modules, "@shop/core")), join(dir, "packages/core"));
    assert.equal(readFileSync(join(modules, "mutable"), "utf8"), "one");
    assert.equal(readFileSync(join(modules, "installed"), "utf8"), "new");
    assert.equal(readFileSync(join(modules, "replace/index.js"), "utf8"), "new");
    assert.equal(existsSync(join(modules, "extra")), false);
    assert.equal(existsSync(join(modules, "removed")), false);
    assert.equal(existsSync(join(dir, "extra.test.js")), false);
  });
  assert.equal(existsSync("index.js"), false);
  repo.git("commit", "--allow-empty", "--no-gpg-sign", "-qm", "Change base");
  await check("different", (dir, cache) => {
    assert.equal(cache.reusedFiles, 0);
  }, repo.git("rev-parse", "HEAD"));
});

test("overlapping comparisons have exclusive trees and interrupted runs release worktrees", async (t) => {
  const { repo, check } = setup(t, "pnpm");
  const before = repo.git("worktree", "list", "--porcelain");
  await check("seed", () => {});
  await check("outer", async (dir, cache) => {
    assert.equal(cache.reusedFiles, 1);
    writeFileSync(join(dir, "node_modules/unchanged"), "outer");
    await check("inner", (other, second) => {
      assert.equal(second.reusedFiles, 0);
      assert.equal(readFileSync(join(other, "node_modules/unchanged"), "utf8"), "same");
    });
  });
  await assert.rejects(check("interrupted", (dir, cache) => {
    assert.equal(cache.reusedFiles, 1);
    throw new Error("interrupted");
  }), /interrupted/);
  assert.equal(repo.git("worktree", "list", "--porcelain"), before);
});

test("--cache reports reuse across CLI processes and still validates sibling manifests", (t) => {
  const { repo, temp } = setup(t, "pnpm");
  function compare() {
    const result = spawnSync(process.execPath, [cli, "--base=HEAD", "--workspace=@shop/web",
      "--json", "--quiet", "--timings", "--cache"], {
      env: { ...process.env, TMPDIR: temp }, encoding: "utf8", timeout: 30000,
    });
    assert.ifError(result.error);
    const report = JSON.parse(result.stdout);
    assert.equal(result.status, report.exitCode);
    return report;
  }
  assert.equal(compare().cache.reusedFiles, 0);
  const warm = compare();
  assert.equal(warm.failures[0].verdict, "branch-only");
  assert.ok(warm.cache.reusedFiles >= 1);
  assert.ok(warm.stages.some(({ stage }) => stage === "cache-save"));
  repo.write("packages/core/package.json", JSON.stringify({ name: "@shop/core", version: "2" }));
  const mismatch = compare();
  assert.equal(mismatch.exitCode, 2);
  assert.match(mismatch.problems[0], /differs on the baseline/);
});

test("cache status and clear target only the current repository and leave active comparisons alone", async (t) => {
  const { repo, temp, check } = setup(t, "npm");
  const other = workspaceFixture("npm");
  t.after(other.cleanup);
  function cache(command, cwd = repo.web) {
    const result = spawnSync(process.execPath, [cli, "cache", command], {
      env: { ...process.env, TMPDIR: temp }, cwd, encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  assert.match(cache("status"), /No saved/);
  await check("saved", () => {});
  assert.match(cache("status"), /1 file · 4 bytes/);
  assert.match(cache("clear", other.cwd), /No saved/);
  await check("busy", (dir, stats) => {
    assert.equal(stats.reusedFiles, 1);
    assert.match(cache("clear"), /No saved/);
    assert.equal(readFileSync(join(dir, "node_modules/unchanged"), "utf8"), "same");
  });
  assert.match(cache("clear"), /Cleared/);
  assert.match(cache("clear"), /No saved/);
  assert.match(cache("status"), /No saved/);
  assert.equal(readFileSync("node_modules/unchanged", "utf8"), "same");
});
