#!/usr/bin/env node
import { main } from "../src/cli.js";

try {
  const report = await main(process.argv.slice(2));
  if (report?.problems.length || report?.failures.some((test) => test.verdict === "unknown")) {
    process.exitCode = 2;
  } else if (report?.failures.length) {
    process.exitCode = 1;
  }
} catch (error) {
  console.error("WasItMe: " + error.message);
  process.exitCode = 2;
}
