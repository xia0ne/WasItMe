import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fixture } from "../scripts/fixture.js";
import {
  applyTestFile, baselineInfo, changedFiles, firstParentHistory, hasTestFile, isHeadAncestor, testChanges, withCheckout,
} from "../src/git.js";

function setup(t) {
  const original = process.cwd();
  const repo = fixture("one\ntwo\nthree\nfour\nfive\n");
  process.chdir(repo.cwd);
  t.after(() => {
    process.chdir(original);
    repo.cleanup();
  });
  return repo;
}

test("test overlays reject non-tests, traversal and linked paths on either side", (t) => {
  const repo = setup(t);
  mkdirSync("base");
  mkdirSync("src");
  repo.write("src/a.test.js", "current");
  repo.write("keep", "original");
  symlinkSync("../keep", "base/math.test.js");
  symlinkSync("..", "base/src");
  symlinkSync("src", "linked");
  symlinkSync("math.test.js", "linked.test.js");
  for (const file of ["../math.test.js", "/math.test.js", ".git/a.test.js", "node_modules/a.test.js",
    "package.json", "src/a.test.js", "math.test.js", "linked/a.test.js", "linked.test.js"]) {
    assert.throws(() => applyTestFile("base", file), /Expected a local|Invalid/, file);
  }
  assert.equal(readFileSync("keep", "utf8"), "original");
  assert.equal(existsSync("a.test.js"), false);
});

test("default baseline names the ref used for the merge base, explicit refs use the tip", (t) => {
  const repo = setup(t);
  const sha = repo.git("rev-parse", "HEAD");
  repo.git("switch", "-q", "main");
  repo.git("commit", "--no-gpg-sign", "--allow-empty", "-qm", "Advance main");
  repo.git("switch", "-q", "feature");
  assert.deepEqual(baselineInfo(), { ref: "main", sha });
  assert.deepEqual(baselineInfo("main"), { ref: "main", sha: repo.git("rev-parse", "main") });
});

test("HEAD ancestry accepts the current commit and its parents, distinguishing other refs from Git failures", (t) => {
  const repo = setup(t);
  const base = repo.git("rev-parse", "HEAD");
  assert.equal(isHeadAncestor(base), true);
  repo.git("commit", "--no-gpg-sign", "--allow-empty", "-qm", "Feature");
  assert.equal(isHeadAncestor(base), true);
  const feature = repo.git("rev-parse", "HEAD");
  repo.git("switch", "-q", "main");
  assert.equal(isHeadAncestor(feature), false);
  assert.throws(() => isHeadAncestor("missing-ref"), /git merge-base/);
});

test("bisect follows the merge commit and rejects a base on the merged side branch", (t) => {
  const repo = setup(t);
  const base = repo.git("rev-parse", "HEAD");
  repo.git("commit", "--no-gpg-sign", "--allow-empty", "-qm", "Feature");
  const side = repo.git("rev-parse", "HEAD");
  repo.git("switch", "-q", "main");
  repo.git("merge", "-q", "--no-ff", "--no-gpg-sign", "-m", "Integrate feature", "feature");
  const head = repo.git("rev-parse", "HEAD");
  assert.deepEqual(firstParentHistory(base), [base, head]);
  assert.deepEqual(firstParentHistory(head), [head]);
  assert.throws(() => firstParentHistory(side), /first-parent history/);
});

test("historical test files must resolve within the checkout, including from subpackages", (t) => {
  const repo = setup(t);
  mkdirSync("app");
  const dir = join(repo.cwd, "app");
  symlinkSync("../math.test.js", "app/linked.test.js");
  assert.equal(hasTestFile(repo.cwd, dir, "../math.test.js"), true);
  assert.equal(hasTestFile(dir, dir, "../math.test.js"), false);
  assert.equal(hasTestFile(dir, dir, "linked.test.js"), false);
});

test("changed files include net changes across the repository from a subdirectory", (t) => {
  const repo = setup(t);
  const base = baselineInfo().sha;
  assert.deepEqual(changedFiles(base), { files: [], deleted: [] });
  repo.git("config", "diff.relative", "true");
  repo.git("config", "diff.external", "missing-diff-command");
  repo.git("config", "core.filemode", "true");
  repo.write(".gitignore", "node_modules\nignored.js\n");
  repo.write("core.js", "committed");
  repo.write("utils.js", "original");
  repo.git("add", ".");
  repo.git("commit", "--no-gpg-sign", "-qm", "Add core");
  const head = repo.git("rev-parse", "HEAD");
  mkdirSync("app");
  repo.write("app/entry.js", "staged");
  repo.write("math.test.js", "staged");
  repo.git("add", "app/entry.js", "math.test.js");
  repo.write("math.test.js", "one\ntwo\nthree\nfour\nfive\n");
  repo.write("utils.js", "unstaged");
  chmodSync("package.json", 0o755);
  repo.write(".hidden.js", "untracked");
  repo.write("ignored.js", "ignored");
  repo.write("app/odd [1]\n.js", "untracked");
  const before = repo.git("status", "--porcelain");
  process.chdir("app");
  assert.deepEqual(changedFiles(base), {
    files: [".gitignore", ".hidden.js", "app/entry.js", "app/odd [1]\n.js", "core.js", "package.json", "utils.js"],
    deleted: [],
  });
  assert.deepEqual(changedFiles(head).files, [
    ".hidden.js", "app/entry.js", "app/odd [1]\n.js", "package.json", "utils.js",
  ]);
  assert.equal(repo.git("status", "--porcelain"), before);
});

test("changed files keep both sides of moves and distinguish untracked replacements from deletions", (t) => {
  const repo = setup(t);
  repo.write("obsolete.js", "original");
  repo.git("add", "obsolete.js");
  repo.git("commit", "--no-gpg-sign", "-qm", "Add obsolete file");
  const base = repo.git("rev-parse", "HEAD");
  repo.git("mv", "math.test.js", "moved [1]\n.test.js");
  repo.git("rm", "--cached", "package.json");
  repo.write("package.json", "{}");
  repo.git("rm", "obsolete.js");
  assert.deepEqual(changedFiles(base), {
    files: ["math.test.js", "moved [1]\n.test.js", "obsolete.js", "package.json"],
    deleted: ["math.test.js", "obsolete.js"],
  });
});

test("combines staged and unstaged hunks, excluding deleted lines and context", (t) => {
  const repo = setup(t);
  repo.git("config", "diff.interHunkContext", "10");
  repo.git("config", "diff.external", "missing-diff-command");
  const file = "math.test.js";
  repo.write(file, "ONE\nNEW\ntwo\nthree\nfour\nfive\n");
  repo.git("add", file);
  repo.write(file, "ONE\nNEW\ntwo\nfour\nFIVE\n");
  const before = repo.git("status", "--porcelain");
  const changes = testChanges(baselineInfo().sha, [{ file }, { file }, { file: "package.json" }]);
  assert.equal(changes.size, 2);
  assert.deepEqual(changes.get(file), { status: "modified", changedLines: [[1, 2], [5, 5]] });
  assert.deepEqual(changes.get("package.json"), { status: "unchanged", changedLines: [] });
  assert.equal(repo.git("status", "--porcelain"), before);
});

test("treats pathspec characters literally for staged and untracked files in subdirectories", (t) => {
  const repo = setup(t);
  mkdirSync("app");
  repo.write("app/new [a].test.js", "one\ntwo\n");
  repo.write("app/new a.test.js", "one");
  repo.git("add", "app/new a.test.js");
  process.chdir("app");
  const changes = testChanges(baselineInfo().sha, [
    { file: "new [a].test.js" },
    { file: "new a.test.js" },
  ]);
  assert.deepEqual(changes.get("new [a].test.js"), { status: "added", changedLines: [[1, 2]] });
  assert.deepEqual(changes.get("new a.test.js"), { status: "added", changedLines: [[1, 1]] });
});

test("preserves rename sources across directories for staged and committed moves", (t) => {
  const repo = setup(t);
  repo.git("config", "diff.relative", "true");
  repo.git("config", "diff.renames", "false");
  mkdirSync("app");
  const file = "test \t[1]\n.test.js";
  repo.git("mv", "math.test.js", "app/" + file);
  process.chdir("app");
  const { sha } = baselineInfo();
  const renamed = { status: "renamed", previousFile: "../math.test.js", changedLines: [] };
  assert.deepEqual(testChanges(sha, [{ file }]).get(file), renamed);
  repo.git("commit", "--no-gpg-sign", "-qm", "Move tests");
  repo.write("app/" + file, "one\ntwo\nTHREE\nfour\nfive\n");
  assert.deepEqual(testChanges(sha, [{ file }]).get(file), { ...renamed, changedLines: [[3, 3]] });
});

test("omits ambiguous index deletions and files outside the checkout", (t) => {
  const repo = setup(t);
  repo.git("rm", "--cached", "math.test.js");
  const changes = testChanges(baselineInfo().sha, [
    { file: "math.test.js" },
    { file: "../outside.test.js" },
    { file: "package.json" },
  ]);
  assert.deepEqual([...changes.keys()], ["package.json"]);
});

test("read-only Git metadata uses a temporary local clone with the requested revision", async (t) => {
  if (process.getuid() === 0) return t.skip("root can write to mode 0555 directories");
  const repo = setup(t);
  const { sha } = baselineInfo();
  repo.write("math.test.js", "new content");
  repo.git("commit", "--no-gpg-sign", "-qam", "Change tests");
  repo.write("math.test.js", "pending edits");
  const checkout = join(repo.cwd, "temporary-base");
  const permissions = statSync(".git").mode;
  chmodSync(".git", 0o555);
  try {
    await assert.rejects(
      withCheckout(sha, checkout, async (dir) => {
        assert.ok(statSync(join(dir, ".git")).isDirectory());
        assert.equal(repo.git("-C", dir, "rev-parse", "HEAD"), sha);
        const contents = readFileSync(join(dir, "math.test.js"), "utf8");
        assert.equal(contents, "one\ntwo\nthree\nfour\nfive\n");
        assert.ok(existsSync(join(dir, "node_modules/vitest")));
        throw Error("interrupted comparison");
      }),
      /interrupted comparison/,
    );
    assert.equal(existsSync(checkout), false);
    assert.equal(existsSync(".git/worktrees"), false);
    assert.equal(readFileSync("math.test.js", "utf8"), "pending edits");
  } finally {
    chmodSync(".git", permissions);
  }
});
