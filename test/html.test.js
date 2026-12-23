import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cli, fixture } from "../scripts/fixture.js";

function run(repo, exit, ...args) {
  const result = spawnSync(process.execPath, [cli, "--json", "--quiet", ...args], {
    cwd: repo.cwd, encoding: "utf8", timeout: 60000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, exit, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
}

test("an offline HTML report escapes test output, filters details and protects existing files", (t) => {
  const repo = fixture(`import {test} from 'vitest';
    test('</script><img src=x>', () => { throw Error('<bad> & worse'); });
    test('hide me', () => {});`);
  t.after(repo.cleanup);
  repo.write("new.test.js", "import {test} from 'vitest';test('new failure',()=>{throw Error('private')});");
  const path = join(repo.cwd, "test report.html");
  const report = run(repo, 2, "--only=also-on-base", "--diagnose", "--html", path);
  const html = readFileSync(path, "utf8");
  assert.equal(report.summary.failed, 2);
  assert.match(html, /2 failed \/ 3 tests/);
  assert.match(html, /&lt;\/script&gt;&lt;img src=x&gt;/);
  assert.match(html, /&lt;bad&gt; &amp; worse/);
  assert.match(html, /Copy command/);
  assert.match(html, /Failure patterns \(1\)/);
  assert.match(html, /href="#case-0"/);
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /<img|private|new failure/);
  const again = run(repo, 2, "--html", path);
  assert.equal(again.diagnostics.at(-1).code, "html-write");
  assert.equal(again.summary.failed, 2);
  assert.equal(readFileSync(path, "utf8"), html);
});

test("HTML shows recurring retry passes for recorded runs only", (t) => {
  const repo = fixture(`import {test} from 'vitest';
    import {existsSync, unlinkSync, writeFileSync} from 'node:fs';
    test('cold', () => {
      if (existsSync('ready')) return unlinkSync('ready');
      writeFileSync('ready','');
      throw Error('retry');
    });`);
  t.after(repo.cleanup);
  run(repo, 1, "--record");
  run(repo, 1, "--record", "--html=local.html");
  run(repo, 1, "--html=share.html");
  assert.match(readFileSync(join(repo.cwd, "local.html"), "utf8"), /Passed on retry in 2 recorded runs/);
  assert.doesNotMatch(readFileSync(join(repo.cwd, "share.html"), "utf8"), /recorded runs/);
});
