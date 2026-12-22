import { main } from "../src/cli.js";
import { fixture } from "./fixture.js";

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

const cwd = process.cwd();
const args = process.argv.slice(2);
const verify = args.includes("--verify-fix");
const correct = "export const total = (price, quantity) => price * quantity;";
const broken = "export const total = (price, quantity) => price + quantity;";
const control = `import { test, expect } from 'vitest';
import { total } from './cart.js';
test('two items at two dollars', () => expect(total(2, 2)).toBe(4));
`;
const repo = fixture(verify ? control : tests);
try {
  repo.write("cart.js", verify ? broken : correct);
  repo.git("add", "cart.js");
  repo.git("commit", "--no-gpg-sign", "-qm", "Add cart");
  repo.write("cart.js", verify ? correct : broken);
  if (verify) {
    repo.write("math.test.js", control + "test('cart total', () => expect(total(3, 4)).toBe(12));");
  } else {
    repo.write("math.test.js", tests + "\ntest('new discount', () => expect(10).toBe(8));");
  }
  process.chdir(repo.cwd);
  const report = await main(["--base", "HEAD", ...args]);
  if (report?.verification) {
    process.exitCode = report.exitCode;
  } else if (report) {
    // The discount test is missing on HEAD unless current tests are applied.
    const verdicts = new Set(report.failures.map((test) => test.verdict));
    const expected = report.appliedTests ? 3 : 4;
    if (report.problems.length || verdicts.size !== expected) process.exitCode = 1;
  }
} catch (error) {
  console.error("WasItMe demo: " + error.message);
  process.exitCode = 2;
} finally {
  process.chdir(cwd);
  repo.cleanup();
}
