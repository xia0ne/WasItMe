import { mkdirSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { fixture } from "./fixture.js";

// Mirror the two install layouts without running a package manager in the demo or CI.
export function workspaceFixture(manager, runner = "vitest", verify = false) {
  const repo = fixture("", runner);
  const { cwd, git, write } = repo;
  const pnpm = manager === "pnpm";
  const web = join(cwd, "packages/web");
  const core = join(cwd, "packages/core");
  try {
    unlinkSync(join(cwd, "node_modules"));
    unlinkSync(join(cwd, "math.test.js"));
    mkdirSync(core, { recursive: true });
    mkdirSync(web);
    mkdirSync(join(cwd, "node_modules"));
    const playwright = runner === "playwright";
    const source = playwright ? "@playwright/test" : runner;
    if (playwright) mkdirSync(join(cwd, "node_modules/@playwright"));
    symlinkSync(join(import.meta.dirname, "../node_modules", source), join(cwd, "node_modules", source));
    mkdirSync(join(cwd, "node_modules/.bin"));
    const bin = { jest: "../jest/bin/jest.js", vitest: "../vitest/vitest.mjs", playwright: "../@playwright/test/cli.js" }[runner];
    symlinkSync(bin, join(cwd, "node_modules/.bin", runner));
    const modules = join(pnpm ? web : cwd, "node_modules/@shop");
    mkdirSync(modules, { recursive: true });
    symlinkSync(pnpm ? "../../../core" : "../../packages/core", join(modules, "core"));
    if (!pnpm) symlinkSync("../../packages/web", join(modules, "web"));
    write("package.json", JSON.stringify({ private: true, workspaces: pnpm ? undefined : ["packages/*"] }));
    if (pnpm) write("pnpm-workspace.yaml", "packages:\n  - 'packages/*'\n");
    write("packages/core/package.json", JSON.stringify({ name: "@shop/core", main: "index.js" }));
    write("packages/web/package.json", JSON.stringify({
      name: "@shop/web",
      dependencies: { "@shop/core": pnpm ? "workspace:*" : "*" },
      scripts: { test: { jest: "jest --runInBand", vitest: "vitest run", playwright: "playwright test" }[runner] },
    }));
    const correct = "exports.total = (price, quantity) => price * quantity;";
    const broken = "exports.total = (price, quantity) => price + quantity;";
    const imports = runner === "jest"
      ? "const { total } = require('@shop/core');"
      : "import { test, expect } from '" + source + "';\nimport { total } from '@shop/core';";
    const test = imports + "\ntest('cart total', () => expect(total(3, 4)).toBe(12));";
    write("packages/core/index.js", verify ? broken : correct);
    if (!verify) write("packages/web/cart.test.js", test);
    git("add", ".");
    git("commit", "--no-gpg-sign", "-qm", "Web consumes the core workspace");
    write("packages/core/index.js", verify ? correct : broken);
    if (verify) write("packages/web/cart.test.js", test);
    return { ...repo, web, core };
  } catch (error) {
    repo.cleanup();
    throw error;
  }
}
