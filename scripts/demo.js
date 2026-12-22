import { spawnSync } from "node:child_process";
import { render } from "../src/report.js";
import { cli, fixture } from "./fixture.js";

// A real two-revision project. No network, timer races, or canned runner output.
const tests = `import { test, expect } from 'vitest';
import { existsSync, writeFileSync } from 'node:fs';
import { total } from './cart.js';

test('cart total', () => expect(total(3, 4)).toBe(12));
test('legacy tax rule', () => expect(0.1).toBe(0.2));
test('cold cache', () => {
  const warm = existsSync('cache');
  writeFileSync('cache', 'warm');
  expect(warm).toBe(true);
});`;

const repo = fixture(tests);
try {
  repo.write("cart.js", "export const total = (price, quantity) => price * quantity;");
  repo.git("add", "cart.js");
  repo.git("commit", "--no-gpg-sign", "-qm", "Add cart");
  repo.write("cart.js", "export const total = (price, quantity) => price + quantity;");
  repo.write("math.test.js", tests + "\ntest('new discount', () => expect(10).toBe(8));");
  const args = process.argv.slice(2);
  const result = spawnSync(
    process.execPath,
    [cli, "--json", "--base", "HEAD", ...args],
    {
      cwd: repo.cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  if (result.error) throw result.error;
  if (!result.stdout) {
    process.exitCode = result.status || 1;
  } else {
    const report = JSON.parse(result.stdout);
    if (args.includes("--json")) process.stdout.write(result.stdout);
    else console.log(render(report));
    // An incomplete comparison is intentional: the discount test doesn't exist on HEAD.
    const verdicts = new Set(report.failures.map((test) => test.verdict));
    if (result.status !== 2 || report.problems.length || verdicts.size !== 4) process.exitCode = 1;
  }
} finally {
  repo.cleanup();
}
