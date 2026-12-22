import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { cli, fixture } from "../scripts/fixture.js";

test("timeout accepts only whole seconds within the Node timer range", () => {
  for (const value of ["0", "-1", "0.5", "2147484", "NaN"]) {
    const result = spawnSync(process.execPath, [cli, "--timeout=" + value], { encoding: "utf8" });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--timeout must be/);
  }
});

test("timeout stops a package script even when its worker ignores SIGTERM", (t) => {
  const repo = fixture("");
  t.after(repo.cleanup);
  repo.write("package.json", JSON.stringify({ scripts: { test: "node worker.cjs" } }));
  repo.write(
    "worker.cjs",
    `process.on("SIGTERM", () => {});
     require("node:fs").writeFileSync("ready", "");
     setTimeout(() => process.exit(1), 15000);`,
  );
  const args = [cli, "--json", "--timeout", "2", "--", "npm", "test"];
  const result = spawnSync(process.execPath, args, {
    cwd: repo.cwd,
    encoding: "utf8",
    timeout: 10000,
    killSignal: "SIGKILL",
  });
  assert.equal(result.status, 2, result.stderr);
  assert.ok(existsSync(join(repo.cwd, "ready")), result.stderr);
  assert.match(JSON.parse(result.stdout).problems.join(" "), /timed out after 2s/);
});

for (const reason of ["SIGINT", "SIGTERM", "timeout"]) {
  test(reason + " interrupts a baseline run and releases its checkout", async (t) => {
    const repo = fixture(`import { test } from "vitest";
      import { writeFileSync } from "node:fs";
      test("total", async () => {
        writeFileSync(process.env.READY_FILE, "");
        await new Promise(resolve => setTimeout(resolve, 15000));
      }, 20000);`);
    t.after(repo.cleanup);
    repo.write(
      "math.test.js",
      'import { test } from "vitest"; test("total", () => { throw Error("bad"); });',
    );
    const before = repo.git("worktree", "list", "--porcelain");
    const edits = repo.git("diff");
    const ready = join(repo.cwd, "ready");
    const args = [cli, "--json"];
    if (reason === "timeout") args.push("--timeout", "3");
    const child = spawn(process.execPath, args, {
      cwd: repo.cwd,
      env: { ...process.env, READY_FILE: ready },
      timeout: 10000,
      killSignal: "SIGKILL",
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    const closed = once(child, "close");
    if (reason !== "timeout") {
      while (!existsSync(ready) && child.exitCode === null && child.signalCode === null) {
        await delay(20);
      }
      child.kill(reason);
    }
    const [code] = await closed;
    assert.equal(code, 2, output);
    assert.ok(existsSync(ready), output);
    const report = JSON.parse(output);
    assert.match(report.problems[0], /^baseline: /);
    assert.equal(report.diagnostics[0].code, reason === "timeout" ? "timeout" : "interrupted");
    assert.equal(report.diagnostics[0].stage, "baseline");
    assert.equal(report.stages.at(-1).stage, "baseline");
    const expected =
      reason === "timeout" ? /timed out after 3s/ : new RegExp("interrupted by " + reason);
    assert.match(report.problems.join(" "), expected);
    assert.equal(report.failures[0].verdict, "unknown");
    assert.equal(repo.git("worktree", "list", "--porcelain"), before);
    assert.equal(repo.git("diff"), edits);
  });
}
