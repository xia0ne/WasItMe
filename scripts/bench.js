import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withCheckout } from "../src/git.js";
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

async function measure(repo, manager, cacheDir) {
  const sha = repo.git("rev-parse", "HEAD");
  const prepare = [];
  const cleanup = [];
  const disk = [];
  const mode = cacheDir ? "warm" : "default";
  for (let i = cacheDir ? -1 : 0; i < 5; i++) {
    const checkout = join(temp, "base-" + mode + "-" + manager + "-" + i);
    let finished;
    const start = performance.now();
    await withCheckout(sha, checkout, (dir, cache) => {
      if (cacheDir && i < 0) return;
      prepare.push(performance.now() - start);
      if (cacheDir) assert.equal(cache.reusedFiles, 4096);
      const load = createRequire(join(dir, "package.json"));
      assert.equal(load("@shop/core").total(3, 4), 12);
      const usage = execFileSync("du", ["-sk", checkout], { encoding: "utf8" });
      disk.push(parseInt(usage, 10));
      finished = performance.now();
    }, repo.web, { cacheDir });
    if (i >= 0) cleanup.push(performance.now() - finished);
  }
  console.log(manager, mode, {
    prepareMs: median(prepare), cleanupMs: median(cleanup), checkoutKiB: median(disk),
  });
}

try {
  console.log("32 workspaces, 4096 × 8 KiB dependency files, median of 5 runs");
  for (const manager of ["npm", "pnpm"]) {
    const repo = workspaceFixture(manager);
    try {
      populate(repo);
      process.chdir(repo.cwd);
      await measure(repo, manager);
      await measure(repo, manager, temp);
    } finally {
      process.chdir(original);
      repo.cleanup();
    }
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
