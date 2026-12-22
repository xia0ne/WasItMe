import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fixture } from "../scripts/fixture.js";
import { reproduce } from "../src/run.js";

test("reruns just one nested parameterized case with special characters", (t) => {
  const repo = fixture("throw Error('unrelated file');");
  t.after(repo.cleanup);
  const file = "cart owner's [total].test.js";
  repo.write(
    file,
    `import { describe, test } from 'vitest';
    describe('cart (US)', () => {
      describe("owner's order", () => {
        test.each([1, 2])('total [$%i] + tax?', () => { throw Error('target'); });
        test('total [$2] + tax? extra', () => { throw Error('unrelated'); });
      });
    });`,
  );
  const name = "cart (US) owner's order total [$2] + tax?";
  const [program, ...args] = reproduce(
    ["vitest", "run", "math.test.js", file, "-t", "total", "--environment", "node"],
    { file, name, line: 4, locationKind: "definition" },
  );
  const result = spawnSync(program, [...args, "--reporter=json", "--outputFile=rerun.json"], {
    cwd: repo.cwd,
    encoding: "utf8",
    timeout: 15000,
  });
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(readFileSync(join(repo.cwd, "rerun.json"), "utf8"));
  assert.equal(report.testResults.length, 1);
  const executed = report.testResults[0].assertionResults.filter((item) => item.status !== "skipped");
  assert.deepEqual(executed.map((item) => item.fullName), [name]);
});

test("package scripts preserve options and replace filters without using stack lines", () => {
  const failure = { file: "src/a.test.js", name: "case", line: 9, locationKind: "failure" };
  for (const manager of ["npm", "pnpm", "yarn"]) {
    const argv = reproduce(
      [manager, "test", "--", "src", "--testNamePattern=c", "--shard", "1/2", "-c", "my config.js"],
      failure,
    );
    assert.deepEqual(argv, [
      manager,
      "test",
      ...(manager === "npm" ? ["--"] : []),
      "./src/a.test.js",
      "-c",
      "my config.js",
      "--run",
      "-t",
      "^case$",
    ]);
  }
});

test("literal control characters in names become single-line regular expressions", () => {
  const name = "one\ntwo\t| ^.*$ \\ \0";
  const argv = reproduce([], { file: "a.test.js", name });
  assert.deepEqual(argv.slice(0, -1), ["npx", "--no-install", "vitest", "run", "./a.test.js", "-t"]);
  const pattern = argv.at(-1);
  assert.doesNotMatch(pattern, /\p{Cc}/u);
  assert.match(name, new RegExp(pattern));
});
