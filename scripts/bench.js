import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withCheckout } from "../src/git.js";
import { cli, fixture } from "./fixture.js";
import { workspaceFixture } from "./workspace-fixture.js";

const original = process.cwd();
const temp = mkdtempSync(join(tmpdir(), "wasitme-bench-"));

function populate(repo) {
  for (let i = 0; i < 30; i++) {
    const dir = "packages/lib-" + i;
    mkdirSync(join(repo.cwd, dir));
    repo.write(dir + "/package.json", JSON.stringify({ name: "lib-" + i }));
  }
  repo.git("add", "packages/lib-*");
  repo.git("commit", "--no-gpg-sign", "-qm", "Add workspace packages");
  const bytes = Buffer.alloc(8192, 97);
  for (let i = 0; i < 128; i++) {
    const dir = "node_modules/dep-" + i;
    mkdirSync(join(repo.cwd, dir));
    for (let j = 0; j < 32; j++) repo.write(dir + "/" + j + ".js", bytes);
  }
}

function median(values) {
  return Math.round(values.sort((a, b) => a - b)[Math.floor(values.length / 2)]);
}

function revisions(repo) {
  const commits = [repo.git("rev-parse", "HEAD")];
  for (let i = 1; i <= 5; i++) {
    repo.write("packages/core/index.js", "exports.total = () => " + i + ";");
    repo.git("commit", "--no-gpg-sign", "-qam", "Revision " + i);
    commits.push(repo.git("rev-parse", "HEAD"));
  }
  return commits;
}

async function measure(repo, manager, commits, cacheDir) {
  const prepare = [];
  const cleanup = [];
  const disk = [];
  const mode = cacheDir ? "warm" : "default";
  for (let i = cacheDir ? -1 : 0; i < 5; i++) {
    const checkout = join(temp, "base-" + mode + "-" + manager + "-" + i);
    let finished;
    const start = performance.now();
    await withCheckout(commits[i + 1], checkout, (dir, cache) => {
      if (cacheDir && i < 0) return;
      prepare.push(performance.now() - start);
      if (cacheDir) assert.equal(cache.reusedFiles, 4096);
      const load = createRequire(join(dir, "package.json"));
      assert.equal(load("@shop/core").total(3, 4), i + 1);
      const usage = execFileSync("du", ["-sk", checkout], { encoding: "utf8" });
      disk.push(parseInt(usage, 10));
      finished = performance.now();
    }, repo.web, { cacheDir, cacheBase: commits[0] });
    if (i >= 0) cleanup.push(performance.now() - finished);
  }
  console.log(manager, mode, {
    prepareMs: median(prepare), cleanupMs: median(cleanup), checkoutKiB: median(disk),
  });
}

function measureRetries() {
  const source = `import { test } from 'vitest';
    test('delayed failure', async () => {
      await new Promise(resolve => setTimeout(resolve, 250));
      throw Error('stable failure');
    });`;
  const repo = fixture(source);
  try {
    for (let i = 1; i < 4; i++) repo.write(i + ".test.js", source);
    repo.git("add", ".");
    repo.git("commit", "--no-gpg-sign", "-qm", "Four independent files");
    const times = { 1: [], auto: [] };
    for (let i = 0; i < 5; i++) {
      for (const limit of i % 2 ? ["auto", "1"] : ["1", "auto"]) {
        const result = spawnSync(process.execPath, [cli, "--quiet", "--json", "--base=HEAD", "--retry-workers", limit], {
          cwd: repo.cwd, encoding: "utf8", timeout: 60000,
        });
        assert.ifError(result.error);
        assert.equal(result.status, 1, result.stderr + result.stdout);
        const report = JSON.parse(result.stdout);
        assert.equal(report.summary.alsoOnBase, 4);
        const retry = report.stages.find(item => item.stage === "retry-1");
        times[limit].push(retry.durationMs);
      }
    }
    console.log("Vitest retry, 4 files × 250 ms, median of 5 runs", {
      oneWorkerMs: median(times[1]), autoMs: median(times.auto),
    });
  } finally {
    repo.cleanup();
  }
}

try {
  console.log("32 workspaces, 4096 × 8 KiB dependency files, median of 5 distinct revisions");
  for (const manager of ["npm", "pnpm"]) {
    const repo = workspaceFixture(manager);
    try {
      populate(repo);
      process.chdir(repo.cwd);
      const commits = revisions(repo);
      await measure(repo, manager, commits);
      await measure(repo, manager, commits, temp);
    } finally {
      process.chdir(original);
      repo.cleanup();
    }
  }
  measureRetries();
} finally {
  rmSync(temp, { recursive: true, force: true });
}
