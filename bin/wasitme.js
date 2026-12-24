#!/usr/bin/env node
import { main } from "../src/cli.js";

try {
  const report = await main(process.argv.slice(2));
  // A completed demo intentionally includes failures. Keep their policy code in the report.
  process.exitCode = report?.runner === "demo" && !report.problems.length ? 0 : report?.exitCode ?? 0;
} catch (error) {
  console.error("WasItMe: " + error.message);
  process.exitCode = 2;
}
