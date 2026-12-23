import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { cli, fixture } from "../scripts/fixture.js";

async function connect(t, repo, protocolVersion = "2025-11-25") {
  const server = spawn(process.execPath, [cli, "mcp"], {
    cwd: repo.cwd, env: { ...process.env, READY_FILE: join(repo.cwd, "ready") }, timeout: 45000,
  });
  const closed = once(server, "close");
  let errors = "";
  server.stderr.on("data", chunk => { errors += chunk; });
  const replies = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
  t.after(async () => {
    server.stdin.end();
    const [status] = await closed;
    repo.cleanup();
    assert.equal(status, 0, errors);
    assert.equal(errors, "");
    assert.equal((await replies.next()).done, true, "Unexpected reply to a notification or cancellation");
  });
  function send(method, id, params) {
    server.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, id, params }) + "\n");
  }
  async function read(id) {
    const { value } = await replies.next();
    assert.ok(value, errors);
    const reply = JSON.parse(value);
    assert.equal(reply.jsonrpc, "2.0");
    assert.equal(reply.id, id);
    return reply;
  }
  let next = 0;
  async function request(method, params) {
    const id = next++;
    send(method, id, params);
    return read(id);
  }
  async function call(name, args, isError = false) {
    const { result } = await request("tools/call", { name, arguments: args });
    assert.equal(result.isError, isError, result.content[0].text);
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    return result.structuredContent;
  }
  const init = await request("initialize", { protocolVersion, capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.equal(init.result.protocolVersion, protocolVersion);
  assert.deepEqual(init.result.capabilities, { tools: {} });
  send("notifications/initialized");
  return { server, request, send, read, call };
}

test("MCP validates messages and tool arguments without running notifications", async t => {
  const repo = fixture("");
  const { server, request, read, send, call } = await connect(t, repo, "2025-06-18");
  server.stdin.write("{\n[]\n");
  assert.equal((await read(null)).error.code, -32700);
  assert.equal((await read(null)).error.code, -32600);
  send("tools/call", undefined, { name: "check_failures" });
  const { tools } = (await request("tools/list")).result;
  assert.equal(tools.length, 5);
  assert.ok(tools.every(tool => tool.inputSchema.additionalProperties === false));
  assert.equal((await request("unsupported")).error.code, -32601);
  assert.equal((await request("tools/call", { name: "unknown" })).error.code, -32602);
  assert.match((await call("find_regression", {}, true)).error, /base/);
  for (const args of [{ runner: "npm" }, { retries: 0 }, { changed: 1 }, { command: "sh" }, { cwd: ".." }]) {
    assert.ok((await call("check_failures", args, true)).error);
  }
  const report = await call("check_failures", { changed: true, base: "missing-ref" }, true);
  assert.equal(report.exitCode, 2);
  assert.equal(report.diagnostics[0].code, "base-resolution");
});

test("MCP compares, bisects, records, verifies and refreshes the summary in one session", async t => {
  const repo = fixture("import { expect, test } from 'vitest'; import { n } from './n.js'; test('n', () => expect(n).toBe(1));");
  const good = "export const n = 1;";
  repo.write("n.js", good);
  repo.git("add", "n.js");
  repo.git("commit", "--no-gpg-sign", "-qm", "pass");
  repo.write("n.js", "export const n = 2;");
  repo.git("commit", "--no-gpg-sign", "-qam", "fail");
  const worktrees = repo.git("worktree", "list", "--porcelain");
  const { call } = await connect(t, repo);
  const report = await call("check_failures", { base: "HEAD^", runner: "vitest", record: true });
  assert.equal(report.exitCode, 1);
  assert.equal(report.branchOnly, 1);
  const history = await call("get_flaky_tests", { limit: 1 });
  assert.equal(history.recordedRuns, 1);
  assert.deepEqual(history.flaky, []);
  const regression = await call("find_regression", { base: "HEAD^" });
  assert.equal(regression.cases[0].bisect.firstBad, repo.git("rev-parse", "HEAD"));
  repo.write("n.js", good);
  const verified = await call("verify_fix", { base: "HEAD" });
  assert.equal(verified.verification["verified-fix"], 1);
  assert.equal(verified.cases[0].verdict, "verified-fix");
  const summary = await call("get_test_summary", { base: "HEAD", changed: true });
  assert.equal(summary.failed, 0);
  assert.equal(summary.total, 1);
  assert.equal(summary.changed.mode, "related");
  assert.ok(!("cases" in summary));
  assert.equal(repo.git("worktree", "list", "--porcelain"), worktrees);
});

test("MCP flaky history counts retry passes across distinct recorded runs", async t => {
  const repo = fixture(`import { test, expect } from 'vitest';
    import { existsSync, writeFileSync } from 'node:fs';
    test('cold cache', () => {
      const warm = existsSync('cache');
      writeFileSync('cache', 'warm');
      expect(warm).toBe(true);
    });`);
  const { call } = await connect(t, repo);
  for (let i = 0; i < 2; i++) {
    const result = await call("check_failures", { record: true });
    assert.equal(result.retryPassed, 1);
    unlinkSync(join(repo.cwd, "cache"));
  }
  const { flaky } = await call("get_flaky_tests", { limit: 1 });
  assert.equal(flaky[0].name, "cold cache");
  assert.equal(flaky[0].count, 2);
  assert.ok(!existsSync(join(repo.cwd, "cache")));
});

test("MCP can ping and cancel an active baseline, then reuse the connection", async t => {
  const repo = fixture(`import { test } from 'vitest'; import { writeFileSync } from 'node:fs';
    test('cart', async () => {
      writeFileSync(process.env.READY_FILE, '');
      await new Promise(resolve => setTimeout(resolve, 30000));
    }, 35000);`);
  repo.write("math.test.js", "import { test } from 'vitest'; test('cart', () => { throw Error('bad'); });");
  const before = repo.git("worktree", "list", "--porcelain");
  const { request, send, call } = await connect(t, repo);
  send("tools/call", "slow", { name: "check_failures", arguments: { base: "HEAD" } });
  const ready = join(repo.cwd, "ready");
  for (let i = 0; i < 600 && !existsSync(ready); i++) await delay(25);
  assert.ok(existsSync(ready));
  assert.deepEqual((await request("ping")).result, {});
  assert.match((await call("check_failures", {}, true)).error, /running/);
  send("notifications/cancelled", undefined, { requestId: "slow" });
  for (let i = 0; i < 200; i++) {
    await delay(25);
    const { result } = await request("tools/call", { name: "get_flaky_tests" });
    if (!result.isError) {
      assert.equal(repo.git("worktree", "list", "--porcelain"), before);
      return;
    }
    assert.match(result.structuredContent.error, /running/);
  }
  assert.fail("Cancelled comparison did not finish cleanup");
});
