export function cartExample(runner, { verify, bisect, changed }) {
  const useJest = runner === "jest";
  const module = runner === "playwright" ? "@playwright/test" : "vitest";
  const prelude = useJest ? "" : "import { test, expect } from '" + module + "';";
  const demoImports = `import { test } from 'node:test';
import { strictEqual } from 'node:assert';`;

  // Run the same cases using the runner's native module format.
  const imports = useJest
    ? `const { total } = require('./cart.js');
const { existsSync, writeFileSync } = require('node:fs');`
    : `${runner === "demo" ? demoImports : prelude}
import { existsSync, writeFileSync } from 'node:fs';
import { total } from './cart.js';`;
  const equal = (actual, expected) => runner === "demo"
    ? `strictEqual(${actual}, ${expected})`
    : `expect(${actual}).toBe(${expected})`;
  const cartTest = `test('cart total', () => ${equal("total(3, 4)", 12)});`;
  const cart = imports + (runner === "demo" ? "\n" : "\n\n") + cartTest;
  const tests = cart + `
test('legacy tax rule', () => ${equal(0.1, 0.2)});
test('cold cache', () => {
  const warm = existsSync('cache');
  writeFileSync('cache', 'warm');
  ${equal("warm", true)};
});`;

  const declaration = useJest ? "exports.total" : "export const total";
  const correct = declaration + " = (price, quantity) => price * quantity;";
  const broken = declaration + " = (price, quantity) => price + quantity;";
  const control = imports + `
test('two items at two dollars', () => ${equal("total(2, 2)", 4)});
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
      repo.write("math.test.js", control + cartTest);
    } else {
      repo.write("math.test.js", tests + `\ntest('new discount', () => ${equal(10, 8)});`);
    }
  }

  const initial = verify ? control : (bisect || changed) ? cart : tests;
  return { initial, prepareCart };
}

export function commitRegression(repo) {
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
