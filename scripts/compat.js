// Opt-in network check. Installs and mutations live in disposable directories.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync,
  rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { withCheckout } from "../src/git.js";
import { workspaces } from "../src/workspace.js";
import { cli } from "./fixture.js";

const modules = join(import.meta.dirname, "../node_modules");

// Each change is [file, original, replacement, expected test name].
const samples = {
  playwright: {
    repo: "microsoft/playwright-examples", sha: "4eb82aedf58321da90332e5f7316b64d5914a6b1", tests: 2,
    setup({ cwd, git, edit }) {
      symlinkSync(modules, join(cwd, "node_modules"));
      // Mirror the upstream clock so each run uses the same HTML without network timing.
      const html = execFileSync("curl", ["-fsSL", "https://demo.playwright.dev/clock/"]);
      assert.equal(createHash("sha256").update(html).digest("hex"), "3c24745c33ae4dce114357f9f16b2a197d5350aea3c5b3eca4b049c6c41065e5");
      writeFileSync(join(cwd, "clock.html"), html);
      git("add", "clock.html");
      edit("tests/clock/clock.spec.ts", '"https://demo.playwright.dev/clock"',
        'require("node:url").pathToFileURL("clock.html").href', 2);
      edit("playwright.config.ts", "use: { ...devices['Desktop Chrome'] },",
        "use: { ...devices['Desktop Chrome'], launchOptions: { executablePath: process.env.WASITME_CHROMIUM } },");
      edit("playwright.config.ts", "fullyParallel: true", "fullyParallel: false, expect: { timeout: 700 }");
      return ["--", "playwright", "test", "tests/clock/clock.spec.ts", "--project=chromium", "-g", "fixed time|advance time"];
    },
    existing: ["tests/clock/clock.spec.ts", "setFixedTime(new Date(\"2024-02-02T10", "setFixedTime(new Date(\"2024-02-02T11", "[chromium] set fixed time"],
    regression: ["clock.html", "today.getMinutes()", "(today.getMinutes() % 30)", "[chromium] manually advance time"],
  },
  vue: {
    repo: "vuejs/core", sha: "25ebe3a42cd80ac0256355c2740a0258cdd7419d", tests: 458,
    install: ["vitest@3.2.4", "vite@5.4.21"],
    setup({ git }) {
      const files = git("ls-files", "packages/shared/__tests__", "packages/reactivity/__tests__").split("\n");
      const tests = files.filter(file => file.endsWith(".spec.ts") && !/(gc|looseEqual|toDisplayString)\.spec\.ts$/.test(file));
      return ["--", "vitest", "run", ...tests, "--project=unit"];
    },
    existing: ["packages/shared/src/cssVars.ts", "return 'initial'", "return 'unset'", "utils/cssVars should normalize css binding values correctly"],
    regression: ["packages/shared/src/normalizeProp.ts", "if (!props) return null", "if (!props) return {}", "normalizeProps should return null when props is null"],
  },
  pinia: {
    repo: "vuejs/pinia", sha: "290db6396e2fb2f628826be3915a6ce32084b9cf", tests: 194,
    install: ["vitest@3.2.4", "vite@7.1.12", "happy-dom@20.0.10", "vue@3.5.22", "@vue/devtools-api@7.7.7", "@vue/test-utils@2.4.6"],
    setup({ edit }) {
      edit("vitest.config.ts", "enabled: true", "enabled: false", 2);
      return ["--", "vitest", "run", "--project=pinia"];
    },
    existing: ["packages/pinia/src/mapHelpers.ts", "export const mapGetters = mapState", "export const mapGetters = mapActions", "Map Helpers mapGetters"],
    regression: ["packages/pinia/src/createPinia.ts", "pinia._e.stop()", "// omit scope disposal", "Store Lifespan dispose stops store reactivity"],
  },
  zod: {
    repo: "colinhacks/zod", sha: "3b946107b6c94b2ac8ff9fb451160c34dc4dd794", tests: 132,
    setup({ cwd, git }) {
      mkdirSync(join(cwd, "node_modules"));
      symlinkSync(join(modules, "vitest"), join(cwd, "node_modules/vitest"));
      symlinkSync("../packages/zod", join(cwd, "node_modules/zod"));
      const config = "packages/zod/vitest.wasitme.mjs";
      writeFileSync(join(cwd, config), 'import {fileURLToPath} from "node:url";\n' +
        'export default {resolve:{alias:{"zod/v4":fileURLToPath(new URL("./src/v4/index.ts", import.meta.url))}}};\n');
      git("add", "-f", config);
      const files = ["number", "tuple", "string", "stringbool", "array", "enum", "record", "literal"];
      return ["--workspace=zod", "--", "vitest", "run", ...files.map(f => "src/v4/classic/tests/" + f + ".test.ts"),
        "--config=vitest.wasitme.mjs"];
    },
    existing: ["packages/zod/src/v4/classic/schemas.ts", "checks.gt(0, params)", "checks.gte(0, params)", ".positive() validation"],
    regression: ["packages/zod/src/v4/classic/schemas.ts", "checks.lt(0, params)", "checks.lte(0, params)", ".negative() validation"],
  },
  redux: {
    repo: "reduxjs/redux", sha: "f4b3ab9ac5370c5520d08383c5fc88e1e1c64587", tests: 6,
    setup({ cwd, env }) {
      symlinkSync(modules, join(cwd, "node_modules"));
      const path = join(cwd, "package.json");
      const pkg = JSON.parse(readFileSync(path));
      pkg.type = "module";
      pkg.main = "./src/index.js";
      pkg.jest.transform = {};
      writeFileSync(path, JSON.stringify(pkg, null, 2));
      env.NODE_OPTIONS = "--experimental-vm-modules";
      return ["--", "jest", "test/compose.spec.js", "--runInBand"];
    },
    existing: ["src/compose.js", "return (arg) => arg", "return (arg) => undefined", "Utils compose returns the first given argument if given no functions"],
    regression: ["src/compose.js", "return funcs[0]", "return (...args) => funcs[0](...args)", "Utils compose returns the first function if given only one"],
  },
};

function installVitest(cwd, temp, sample) {
  const prefix = join(temp, "tools");
  execFileSync("npm", ["install", "--prefix", prefix, "--ignore-scripts", "--no-audit", "--no-fund", ...sample.install]);
  const dest = join(cwd, "node_modules");
  renameSync(join(prefix, "node_modules"), dest);
  for (const member of workspaces(cwd)) {
    if (!member.name || (sample === samples.pinia && member.name !== "pinia")) continue;
    const link = join(dest, member.name);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(relative(dirname(link), join(cwd, member.path)), link);
  }
}

async function check(sample, temp) {
  const cwd = join(temp, "project");
  mkdirSync(cwd);
  const env = { ...process.env, TMPDIR: temp };
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  git("fetch", "-q", "--depth=1", "https://github.com/" + sample.repo + ".git", sample.sha);
  git("checkout", "-q", "--detach", sample.sha);
  function edit(file, before, after, count = 1) {
    const path = join(cwd, file);
    const source = readFileSync(path, "utf8");
    assert.equal(source.split(before).length - 1, count, file);
    writeFileSync(path, source.replaceAll(before, after));
  }
  if (sample.install) installVitest(cwd, temp, sample);
  const args = sample.setup({ cwd, git, env, edit });
  const state = () => [git("worktree", "list", "--porcelain"), git("status", "--porcelain"), git("diff", "HEAD")];
  function run(expected) {
    const before = state();
    const result = spawnSync(process.execPath, [cli, "--base=HEAD", "--timings", "--json", "--quiet", "--timeout=60", ...args],
      { cwd, env, encoding: "utf8" });
    assert.ifError(result.error);
    assert.deepEqual(state(), before);
    assert.deepEqual(readdirSync(temp).filter(name => name.startsWith("wasitme-")), []);
    assert.equal(result.status, expected, result.stderr + result.stdout);
    const report = JSON.parse(result.stdout);
    assert.deepEqual(report.problems, []);
    return report;
  }
  const control = run(0);
  assert.equal(control.total, sample.tests);
  assert.equal(control.summary.failed, 0);
  edit(...sample.existing.slice(0, 3));
  git("add", "-u");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-q", "--no-gpg-sign", "-m", "Existing failure");
  edit(...sample.regression.slice(0, 3));
  const runs = [];
  for (let i = 0; i < 3; i++) {
    const report = run(1);
    assert.equal(report.total, control.total);
    assert.equal(report.failures.length, 2);
    assert.deepEqual(Object.fromEntries(report.failures.map(test => [test.name, test.verdict])), {
      [sample.existing[3]]: "also-on-base", [sample.regression[3]]: "branch-only",
    });
    const duration = name => report.stages.find(stage => stage.stage === name).durationMs;
    runs.push({
      totalMs: report.durationMs,
      checkoutMs: duration("checkout"),
      dependenciesMs: duration("dependencies"),
      cleanupMs: duration("cleanup"),
    });
  }
  const original = process.cwd();
  let checkoutKiB;
  try {
    process.chdir(cwd);
    await withCheckout(git("rev-parse", "HEAD"), join(temp, "measure"), (dir, cache, root) => {
      checkoutKiB = parseInt(execFileSync("du", ["-sk", root], { encoding: "utf8" }), 10);
    }, join(cwd, control.workspace?.path ?? "."));
  } finally {
    process.chdir(original);
  }
  console.log(JSON.stringify({ project: sample.repo, node: process.version, tests: control.total, checkoutKiB, runs }));
}

const names = process.argv.slice(2);
for (const name of names.length ? names : Object.keys(samples)) {
  assert.ok(Object.hasOwn(samples, name), "Unknown project: " + name);
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "wasitme-compat-")));
  try {
    await check(samples[name], temp);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
