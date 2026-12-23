import assert from "node:assert/strict";
import { test } from "node:test";
import { diagnose } from "../src/diagnose.js";
import { render } from "../src/report.js";

test("failure patterns preserve distinct values and sort by affected count, then first appearance", () => {
  const early = "2026-01-01T12:00:00Z";
  const late = "2026-01-02T12:00:00.001+01:00";
  const first = "11111111-aaaa-bbbb-cccc-012345678901";
  const second = "22222222-aaaa-bbbb-cccc-012345678901";
  const failures = [
    "Error: Cannot find module 'cart'",
    "Error: request " + first + " at " + early + " returned 500",
    "Error: Cannot find module 'cart'",
    "Error: request " + second + " at " + late + " returned 500",
    "Error: request " + first + " at " + early + " returned 501",
    "Error: request %uuid at %timestamp returned 500",
    "AssertionError: expected " + early,
    "AssertionError: expected " + late,
    "Error: expect(received).toBe(expected)\nReceived: " + first,
    "Error: expect(received).toBe(expected)\nReceived: " + second,
    "", "",
    "TypeError: missing cart", "TypeError: missing cart", "TypeError: missing cart",
  ].map((error) => ({ error, verdict: "branch-only" }));
  failures[1].verdict = "retry-passed";
  const groups = diagnose(failures);
  assert.deepEqual(groups.map((group) => group.members), [
    [12, 13, 14], [0, 2], [1, 3], [4], [5], [6], [7], [8], [9], [10], [11],
  ]);
  assert.deepEqual(groups.slice(0, 3).map((group) => group.category), ["runtime", "module", "other"]);
  assert.equal(groups[0].match, "exact");
  assert.equal(groups[2].match, "normalized");
  assert.match(groups[2].hint, /Verdicts differ/);
  assert.equal(groups.at(-1).match, "single");
  assert.match(groups.at(-1).hint, /No error message/);
  assert.deepEqual(diagnose([]), []);
});

test("a common bisection boundary is suggested only when all members have one", () => {
  const failure = { error: "TimeoutError: secret", verdict: "branch-only", file: "cart.js", name: "<test>" };
  const located = { ...failure, bisect: { firstBad: { sha: "123456789abcdef" } } };
  assert.match(diagnose([located, located])[0].hint, /first failing commit 12345678/);
  assert.doesNotMatch(diagnose([located, failure])[0].hint, /first failing commit/);
  const failures = [failure, failure];
  const report = { failures, total: 2, problems: [], diagnosis: diagnose(failures) };
  const terminal = render(report, false, { quiet: true });
  assert.match(terminal, /timeout · 2 failures/);
  assert.doesNotMatch(terminal, /cart\.js|secret/);
  const markdown = render(report, true);
  assert.match(markdown, /&lt;test&gt;/);
  assert.doesNotMatch(markdown, /<test>|secret/);
});
