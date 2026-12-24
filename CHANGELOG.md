# WasItMe releases

## 1.13.0 · Built-in demo and CLI help

- Run `npx wasitme demo` from any directory to compare four cart failures in a temporary Git repository. The example uses Node’s built-in test runner and cleans up after each run.
- Try `demo -i`, `demo --bisect` or `demo --verify-fix` to inspect attempts, find the regression or verify the fix. Demo reports identify the runner as `demo` and preserve the example’s policy exit code.
- Added `wasitme help` as an alias for `--help` and `-h`. Use `wasitme help demo` or `wasitme demo --help` for examples.

## 1.12.0 · npm distribution

- Prepared the MIT-licensed CLI and MCP server for npm with zero runtime dependencies. Run `npx wasitme doctor --base HEAD` to check a project or `npm install -g wasitme` for a global install.
- Added offline checks for npx, global installs and MCP discovery alongside the existing project installation tests.
- Added a GitHub Actions workflow for npm trusted publishing on stable GitHub releases after both platform checks pass.

## 1.11.0 · Private release

- Added `--agent` for single-line JSON with complete counts, priority cases, verification verdicts and bisection bounds. Use `--save-json` to keep the v1 evidence from the same run.
- Added `wasitme mcp` with five stdio tools for attribution, verification, bisection, flaky history and fresh summaries. Active comparisons support cancellation and checkout cleanup.
- Updated the Codex and Claude Code skill and documented the [measured token counts](README.md#report-size) for Vitest, Jest and Playwright Test.

## 1.10.0 · Private release

- Scoped duplicate-name diagnostics to comparisons that require the ambiguous identity. Passing duplicates in unrelated tests now allow ordinary attribution to complete.
- Added `npm run test:compat` for pinned upstream projects and [measurements](docs/compatibility.md) covering seeded regressions, existing failures, timings, disk usage and cleanup on Node 22 and 24.

## 1.9.0 · Private release

- Added `wasitme init` with a terminal wizard, `--dry-run` previews, JSON output and exclusive creation of Git-root defaults.
- Added automatic runner selection for tests and `doctor` from the selected package's test script, configuration and dependencies. Use `--runner` when multiple frameworks match.
- Added `--interactive` (`-i`) to search completed results and inspect attempts, errors, rerun commands and bisection evidence.

## 1.8.0 · Private release

- Added `--retry-workers auto|N`, `retryWorkers` in project defaults and the `retry-workers` Action input for file-aware worker limits. JSON and stage timings show the requested limit on each follow-up run.
- Extended verified workspace cache reuse to bisection probes. `npm run bench` now measures distinct revisions and one-worker versus automatic Vitest retries.

## 1.7.0 · Private release

- Added Playwright Test support for direct commands, package scripts, configuration, doctor and the GitHub Action. Run `npm run demo -- --runner playwright --diagnose` for a browser-free example.
- Added project-aware reruns, native change selection, comparison and fix verification with Playwright Test 1.66.1. The CLI uses the project's installed runner and keeps test output in a temporary directory.

## 1.6.0 · Private release

- Added `--diagnose` and the Action input `diagnose` to group similar failures and suggest checks based on verdicts, source changes and bisection evidence. HTML groups link to individual cases, and v1 JSON exposes the groups under `diagnosis`.

## 1.5.0 · Private release

- Added `--save-json`, `--previous` and `history --trend` for count changes across test reports and local runs.
- Added optional same-repository PR summary comments on GitHub.com, Action report files and the `branch-only-delta` output.

## 1.4.0 · Private release

- Added `--html <path>` for a standalone offline report with search, verdict filters, attempt details, copyable reruns, bisection evidence and optional local retry history. Try `npm run demo -- --html report.html`.

## 1.3.0 · Private release

- Added `--record` to save a local summary before output filtering. Linked worktrees share the latest 100 runs. Successful writes add `recordedAt` to v1 test reports.
- Added `wasitme history` to inspect recent runs, `--regressions` to trace branch-only failures and `--flaky` to find tests that passed on retry in at least two recorded runs. Try `npm run demo -- history --flaky`.
- Added `--limit` and `--json` for history queries and `wasitme history clear` to remove this repository's records.

## 1.2.0 · Private release

- Added `--changed` for Vitest and Jest. The initial run selects tests related to changes since the resolved Git base. Retries, fix verification and bisection use concrete test files.
- Added `changed` to v1 JSON reports, with changed paths, test files and a reason when the full scope runs. Terminal and Markdown summaries distinguish clean checkouts from runs with zero related tests.
- Added the GitHub Action input `changed` and output `changed-mode`. Try `npm run demo -- --changed` to see a cart regression isolated from an unrelated tax failure.

## 1.1.0 · Private release

- Added `--bisect` to locate each stable branch-only regression on the first-parent history of `HEAD`. The search shares checkouts across tests and reports the last passing commit, first failing commit, subject and author.
- Added `working-tree` and `inconclusive` outcomes for failures that only reproduce locally or lack a reliable boundary. An inconclusive search exits 2.
- Added optional `bisect` fields to the v1 JSON report, GitHub Action input and annotations, and an eight-commit example in `npm run demo -- --bisect`.

## 1.0.0 · Private release

- Added `wasitme doctor` for read-only project checks and `--version` for identifying an installed build.
- Added an editor schema for `wasitme.config.json`. Configuration values are validated before applying overrides. Use `--no-config` to bypass invalid project defaults. An empty `--base` now produces a usage error.
- Preserved the original timeout or interruption diagnostic when process group cleanup fails, including the cleanup error in the message.
- Kept test reports at `schemaVersion: 1` and the existing 0, 1 and 2 exit policies. `doctor --json` uses a separate checks object.
- Added automated schema validation and offline installation tests for private tarballs across npm and pnpm workspaces with Vitest and Jest.

## 0.9.0

Added the local GitHub Action, source annotations, step summaries and outputs, project defaults and repository-scoped cache commands.

## 0.8.0

Added stage timings, opt-in workspace dependency reuse and the workspace benchmark.

## 0.7.0

Added npm and pnpm workspaces, isolated baseline dependency links and package selection.

## 0.6.0

Added Jest support alongside Vitest.
