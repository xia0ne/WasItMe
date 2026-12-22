#!/usr/bin/env node
import { parseArgs, stripVTControlCharacters } from "node:util";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyze } from "../src/analyze.js";
import { render } from "../src/report.js";

const help =
  "WasItMe · Check Vitest failures against Git\n\n" +
  "  wasitme [options] [-- vitest run | npm test | pnpm test | yarn test]\n\n" +
  "  --base <ref>       Compare an exact revision (default: merge base with main)\n" +
  "  --retries <n>      Retry failing files 1–5 times (default: 1)\n" +
  "  --base-retries <n> Repeat baseline checks 0–5 times (default: 0)\n" +
  "  --timeout <sec>    Limit each test run in seconds (default: unlimited)\n" +
  "  --json             Print a machine-readable report\n" +
  "  --markdown         Print a pull request summary\n" +
  "  --report <path>    Also save Markdown to a file\n" +
  "  -h, --help         Show help\n\n" +
  "Exit: 0 green, 1 initial failures, 2 incomplete analysis or usage error.";

async function main(argv) {
  const split = argv.indexOf("--");
  const { values } = parseArgs({
    args: split < 0 ? argv : argv.slice(0, split),
    options: {
      help: { type: "boolean", short: "h" },
      base: { type: "string" },
      retries: { type: "string", default: "1" },
      "base-retries": { type: "string", default: "0" },
      timeout: { type: "string" },
      report: { type: "string" },
      json: { type: "boolean" },
      markdown: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(help);
    return 0;
  }
  if (values.json && values.markdown) throw new Error("Choose --json or --markdown.");
  if (!/^[1-5]$/.test(values.retries)) throw new Error("--retries must be 1–5.");
  if (!/^[0-5]$/.test(values["base-retries"])) throw new Error("--base-retries must be 0–5.");
  // Node's timers accept at most 2^31 - 1 milliseconds.
  if (
    values.timeout !== undefined &&
    (!/^[1-9]\d*$/.test(values.timeout) || Number(values.timeout) > 2147483)
  ) {
    throw new Error("--timeout must be an integer from 1 to 2147483 seconds.");
  }
  const tmp = mkdtempSync(join(tmpdir(), "wasitme-"));
  try {
    const command = split < 0 ? [] : argv.slice(split + 1);
    const report = await analyze(
      command,
      {
        base: values.base,
        retries: Number(values.retries),
        baseRetries: Number(values["base-retries"]),
        timeout: values.timeout && Number(values.timeout),
      },
      tmp,
      console.error,
    );
    if (values.report) writeFileSync(values.report, render(report, true) + "\n", { flag: "wx" });
    if (values.markdown) {
      for (const problem of report.problems) console.error(stripVTControlCharacters(problem));
    }
    console.log(values.json ? JSON.stringify(report, null, 2) : render(report, values.markdown));
    if (report.problems.length || report.failures.some((t) => t.verdict === "unknown")) return 2;
    return report.failures.length ? 1 : 0;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error("WasItMe: " + error.message);
  process.exitCode = 2;
}
