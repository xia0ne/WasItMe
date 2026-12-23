import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { main } from "../src/cli.js";
import { cli, fixture } from "./fixture.js";
import { workspaceFixture } from "./workspace-fixture.js";

const cwd = process.cwd();
const args = process.argv.slice(2);
const { values } = parseArgs({
  args,
  options: { runner: { type: "string" }, workspace: { type: "string" } },
  strict: false,
});
const verify = args.includes("--verify-fix");
const bisect = args.includes("--bisect");
const changed = args.includes("--changed");
const separator = args.indexOf("--");
// Keep user-requested reports outside the disposable fixture.
for (let i = 0; i < (separator < 0 ? args.length : separator); i++) {
  const match = /^(--html|--report|--save-json|--previous)(?:=(.*))?$/.exec(args[i]);
  if (!match) continue;
  if (match[2]) args[i] = match[1] + "=" + resolve(match[2]);
  if (match[2] === undefined && args[i + 1] && !args[i + 1].startsWith("-")) {
    args[i + 1] = resolve(args[i + 1]);
  }
}
const program = separator >= 0 ? args[separator + 1] : undefined;
const useJest = values.runner === "jest" || program === "jest";
const runner = useJest ? "jest" : (values.runner ?? program) === "playwright" ? "playwright" : "vitest";
const module = runner === "playwright" ? "@playwright/test" : "vitest";
const prelude = useJest ? "" : "import { test, expect } from '" + module + "';";

// Run the same cases using the runner's native module format.
const imports = useJest
  ? `const { total } = require('./cart.js');
const { existsSync, writeFileSync } = require('node:fs');`
  : `${prelude}
import { existsSync, writeFileSync } from 'node:fs';
import { total } from './cart.js';`;
const cart = imports + `

test('cart total', () => expect(total(3, 4)).toBe(12));`;
const tests = cart + `
test('legacy tax rule', () => expect(0.1).toBe(0.2));
test('cold cache', () => {
  const warm = existsSync('cache');
  writeFileSync('cache', 'warm');
  expect(warm).toBe(true);
});`;

const declaration = useJest ? "exports.total" : "export const total";
const correct = declaration + " = (price, quantity) => price * quantity;";
const broken = declaration + " = (price, quantity) => price + quantity;";
const control = imports + `
test('two items at two dollars', () => expect(total(2, 2)).toBe(4));
`;
function prepareCart(repo) {
  repo.write("cart.js", verify ? broken : correct);
  if (changed) {
    repo.write("tax.test.js", prelude + "test('legacy tax rule', () => expect(0.1).toBe(0.2));");
    repo.git("add", "tax.test.js");
  }
  repo.git("add", "cart.js");
  repo.git("commit", "--no-gpg-sign", "-qm", "Add cart");
  repo.write("cart.js", verify ? correct : broken);
  if (bisect || (changed && !verify)) return;
  if (verify) {
    repo.write("math.test.js", control + "test('cart total', () => expect(total(3, 4)).toBe(12));");
  } else {
    repo.write("math.test.js", tests + "\ntest('new discount', () => expect(10).toBe(8));");
  }
}

function commitRegression(repo) {
  repo.git("branch", "cart-base");
  let bad;
  for (let i = 1; i <= 8; i++) {
    if (i === 5) {
      repo.git("commit", "--no-gpg-sign", "-qam", "Add price and quantity in the cart total");
      bad = repo.git("rev-parse", "HEAD");
    } else {
      repo.git("commit", "--no-gpg-sign", "--allow-empty", "-qm", "Unrelated change " + i);
    }
  }
  return bad;
}

function recordExamples() {
  // Start each comparison cold so the same test passes on its first retry.
  for (let i = 0; i < 2; i++) {
    rmSync("cache", { force: true });
    const result = spawnSync(process.execPath, [cli, "--record", "--base=HEAD", "--fail-on=branch-only", "--quiet", "--json"], {
      encoding: "utf8", timeout: 60000,
    });
    if (result.error) throw result.error;
    if (result.status !== 1) throw new Error(result.stderr || result.stdout);
    const { recordedAt, summary } = JSON.parse(result.stdout);
    if (!recordedAt || summary.retryPassed !== 1 || summary.branchOnly !== 1) {
      throw new Error("Expected a saved cart regression and a retry pass.");
    }
  }
}

const repo = values.workspace
  ? workspaceFixture(program === "pnpm" ? "pnpm" : "npm", runner, verify)
  : fixture(verify ? control : (bisect || changed) ? cart : tests, runner);
try {
  if (!values.workspace) prepareCart(repo);
  const expectedBad = bisect && commitRegression(repo);
  process.chdir(repo.cwd);
  const showHistory = args[0] === "history";
  if (showHistory) recordExamples();
  const report = await main(showHistory ? args : ["--base", bisect ? "cart-base" : "HEAD", ...args]);
  if (showHistory) {
    process.exitCode = report?.exitCode ?? 0;
  } else if (report && bisect) {
    if (report.problems.length || report.failures[0]?.bisect?.firstBad?.sha !== expectedBad) process.exitCode = 1;
  } else if (report?.verification) {
    process.exitCode = report.exitCode;
  } else if (report && (values.workspace || changed)) {
    if (report.problems.length || report.failures[0]?.verdict !== "branch-only") process.exitCode = 1;
    if (changed && report.total !== 1) process.exitCode = 1;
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
