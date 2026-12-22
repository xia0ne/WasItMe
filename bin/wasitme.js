#!/usr/bin/env node
import { main } from "../src/cli.js";

try {
  const report = await main(process.argv.slice(2));
  process.exitCode = report?.exitCode ?? 0;
} catch (error) {
  console.error("WasItMe: " + error.message);
  process.exitCode = 2;
}
