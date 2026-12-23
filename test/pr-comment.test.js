import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareComment } from "../src/pr-comment.js";

async function upsertComment(markdown, token) {
  const publish = prepareComment(token);
  return publish ? publish(markdown) : false;
}

const repo = "shop/cart";
const token = "test-installation-token";
const marker = "<!-- wasitme:pr-summary -->\n";
const bot = { type: "Bot", login: "github-actions[bot]" };
const url = "https://api.github.com/repos/shop/cart/issues/";

function setup(t, head = repo) {
  const dir = mkdtempSync(join(tmpdir(), "wasitme-comment-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const event = join(dir, "event.json");
  const pr = { number: 42, head: { repo: { full_name: head } }, base: { repo: { full_name: repo } } };
  writeFileSync(event, JSON.stringify({ pull_request: pr }));
  const previous = process.env;
  t.after(() => { process.env = previous; });
  process.env = {
    ...previous, GITHUB_API_URL: "https://api.github.com", GITHUB_EVENT_NAME: "pull_request",
    GITHUB_EVENT_PATH: event, GITHUB_REPOSITORY: repo,
  };
  const requests = [];
  const responses = [];
  t.mock.method(globalThis, "fetch", async (address, options) => {
    requests.push({ address, ...options });
    const response = responses.shift();
    if (response instanceof Error) throw response;
    if (response instanceof Response) return response;
    return Response.json(response ?? {});
  });
  return { requests, responses };
}

test("PR comment creates a bounded report and leaves other authors' comments alone", async (t) => {
  const { requests, responses } = setup(t);
  responses.push([
    { id: 1, user: { type: "User", login: "alex" }, body: marker },
    { id: 2, user: { type: "Bot", login: "other[bot]" }, body: marker },
    { id: 3, user: bot, body: "quoted " + marker },
  ]);
  const report = "### WasItMe\n- <code>@alice ![image](link) <img> " + token + "</code>\n" + "x".repeat(66000);
  assert.equal(await upsertComment(report, token), true);
  assert.deepEqual(requests.map((req) => req.method), ["GET", "POST"]);
  assert.equal(requests[1].address, url + "42/comments");
  for (const req of requests) {
    assert.equal(req.headers.Authorization, "Bearer " + token);
    assert.equal(req.redirect, "error");
  }
  const { body } = JSON.parse(requests[1].body);
  assert.ok(body.startsWith(marker + "### WasItMe\n- <code>"));
  assert.doesNotMatch(body, /@alice|!\[|<img>|test-installation-token/);
  assert.match(body, /Summary truncated/);
  assert.ok(body.length < 65536);
});

test("PR comment updates the marked Actions bot comment on later pages and skips identical text", async (t) => {
  const { requests, responses } = setup(t);
  const comment = { id: 98, user: bot, body: marker + "previous" };
  responses.push(Array(100).fill({}), [comment]);
  assert.equal(await upsertComment("latest", token), true);
  assert.deepEqual(requests.map((req) => req.method), ["GET", "GET", "PATCH"]);
  assert.equal(requests[1].address, url + "42/comments?per_page=100&page=2");
  assert.equal(requests[2].address, url + "comments/98");
  const { body } = JSON.parse(requests[2].body);
  assert.equal(body, marker + "latest");
  responses.push([{ ...comment, body }]);
  await upsertComment("latest", token);
  assert.equal(requests.length, 4);
});

test("PR comment skips forks and other events and rejects invalid input before making requests", async (t) => {
  const { requests } = setup(t, "fork/cart");
  assert.equal(await upsertComment("x"), false);
  process.env.GITHUB_EVENT_NAME = "pull_request_target";
  process.env.GITHUB_EVENT_PATH = "";
  assert.equal(await upsertComment("x", token), false);
  process.env.GITHUB_EVENT_NAME = "pull_request";
  await assert.rejects(upsertComment("x", token), /Cannot read/);
  assert.deepEqual(requests, []);
});

test("PR comment fails closed on API errors, missing credentials or excessive pagination", async (t) => {
  const { requests, responses } = setup(t);
  await assert.rejects(upsertComment("x"), /pull-requests: write/);
  responses.push(new Error(token), new Response(token, { status: 403 }), new Response(token));
  await assert.rejects(upsertComment("x", token), { message: "GitHub PR comment GET failed." });
  await assert.rejects(upsertComment("x", token), { message: "GitHub PR comment GET returned HTTP 403." });
  await assert.rejects(upsertComment("x", token), /Invalid GitHub comment list/);
  responses.push(...Array(10).fill(Array(100).fill({})));
  await assert.rejects(upsertComment("x", token), /1000 PR comments/);
  assert.equal(requests.length, 13);
  assert.ok(requests.every(({ method }) => method === "GET"));
});
