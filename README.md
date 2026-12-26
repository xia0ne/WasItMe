<div align="center">
  <h1>WasItMe</h1>
  <p><b>Did my change break this test, or was it already failing?</b></p>
  <p><a href="https://xia0ne.github.io/WasItMe/">Website</a> · <a href="https://xia0ne.github.io/WasItMe/?lang=en#demo">Interactive demo</a> · <a href="README_CN.md">中文</a> · <a href="CHANGELOG.md">v1.13.0</a></p>
  <a href="https://www.npmjs.com/package/wasitme"><img src="https://img.shields.io/npm/v/wasitme?style=flat-square&amp;logo=npm&amp;logoColor=white&amp;color=CB3837" alt="WasItMe on npm" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-22.12%2B-387A4F?style=flat-square&amp;logo=nodedotjs&amp;logoColor=white" alt="Node.js 22.12+" /></a>
  <a href="#quick-start"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-326E99?style=flat-square" alt="macOS and Linux" /></a>
  <a href="package.json"><img src="https://img.shields.io/badge/runtime_deps-0-12524E?style=flat-square" alt="Zero runtime dependencies" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-12524E?style=flat-square" alt="MIT License" /></a>
</div>

**WasItMe** is a CLI that shows which test failures your changes introduced. It retries failing **Vitest**, **Jest** and **Playwright Test** files, then checks persistent failures against a Git baseline in a temporary directory.

[Quick start](#quick-start) · [Your project](#check-your-project) · [Verdicts](#reading-the-results) · [Features](#features)

## Quick Start

Try the shopping cart demo from any directory on macOS or Linux with **Node.js 22.12+** and **Git**. It runs real assertions with Node’s built-in test runner and cleans up the temporary repository afterward.

```bash
npx wasitme demo
```

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/hero.svg" />
    <img src="docs/hero.gif" width="1000" alt="WasItMe compares four failures with HEAD. Only cart total fails twice locally and passes on HEAD." />
  </picture>
</p>

**Four tests fail. Start with `cart total`.** Four items at three dollars each should cost `3 × 4 = 12`. The new code adds the price and quantity, giving `3 + 4 = 7`. The same test passes on `HEAD`.

<details>
<summary><strong>Demo options · Inspect, bisect and verify</strong></summary>

```bash
npx wasitme demo -i            # Enter 1 to inspect the retries, then q to quit
npx wasitme demo --bisect      # Find the commit that changed the formula
npx wasitme demo --verify-fix  # Run the regression test against the old and fixed code
```

</details>

### Check your project

In a trusted Git checkout with your test dependencies installed, run `doctor` to check the setup. Then choose a baseline.

```bash
npx wasitme doctor --base HEAD
npx wasitme --base HEAD        # Compare uncommitted edits with the latest commit
npx wasitme                    # Compare the working tree with the branch point by default
```

Run `npx wasitme help` for all commands or `npx wasitme help demo` for demo options.

<details>
<summary><strong>Installation · Global, project or offline</strong></summary>

### Installation

Install globally for the `wasitme` commands below, or prefix each command with `npx`. To pin the CLI in a project, run `npm install -D --save-exact wasitme@1.13.0`.

```bash
npm install -g wasitme
wasitme --version
```

For an offline installation, run `npm install -g --offline ./wasitme-1.13.0.tgz` from the tarball directory. The package includes the Chinese README, schemas, Action, Skill and demo images. After a local install, find them under `node_modules/wasitme/`.

</details>

## Reading the Results

| Terminal | JSON verdict | Evidence from the cart demo |
| --- | --- | --- |
| **Branch only** | `branch-only` | `cart total` failed twice locally and passed on the base. Inspect the price calculation first. |
| **Also on base** | `also-on-base` | `legacy tax rule` failed with the same error on both revisions. |
| **Passed on retry** | `retry-passed` | `cold cache` passed once the first run had warmed the cache. |
| **Inconclusive** | `unknown` | The base has no `new discount` test to compare. |

<details>
<summary><strong>Baselines, verdicts and rerun commands</strong></summary>

Try `npx wasitme demo --apply-tests-to-base`. WasItMe copies the current test file into the baseline checkout. The discount assertion now fails on both revisions, so it moves to **Also on base**. [View the original four verdicts](docs/demo.svg)

The demo exits `0` for the expected results. Its JSON report uses `runner: "demo"` and preserves the example project’s policy `exitCode`. The default example reports `2` because the discount test is missing on the base.

<strong>How to read line numbers and rerun a test</strong>

WasItMe shows the declaration line when available, plus a separate failure line when the stack points elsewhere in the same file. Without a declaration it falls back to the stack location. Run the command after `Rerun` in the project directory where you invoked WasItMe. All three runners target the full test name. Vitest can also use the declaration line. Jest uses `--runTestsByPath` to match the file literally.

When a base is available, WasItMe checks committed and local test file changes, including untracked files. In the demo, `math.test.js` changed because a new test was appended. The `cart total` line itself stayed the same. A changed definition or failure line gets its own note. Git-detected renames show the previous path. Matching still requires the same file path and full name, so a moved test can be inconclusive.

<strong>How WasItMe selects the base and matches failures</strong>

By default, WasItMe uses the merge base of `HEAD` and the first available ref in this order: `origin/HEAD`, `origin/main`, `main`, `origin/master`, `master`. Use `--base <ref>` to select an exact revision. In shallow CI checkouts, fetch enough history first.

WasItMe retries failing files once by default (`--retries 1` to `5`). The baseline runs once by default. Use `--base-retries 0` to `5` to request additional runs in the same temporary worktree. If a test changes outcome across baseline runs, reports a different error, disappears or gets skipped, its verdict is **Inconclusive**.

WasItMe matches tests by relative path and full test name, then compares the first meaningful error message after removing stack frames, terminal colors and checkout prefixes. Matching errors can still have different causes. By default the baseline runs its own tests.

</details>

## Features

<details>
<summary><strong>Command reference by task</strong></summary>

| Question | Run in your project | What to look for |
| --- | --- | --- |
| Did my uncommitted edits break a test? | `wasitme --base HEAD` | [Failures that pass on committed `HEAD`](#reading-the-results) |
| Which tests depend on the files I edited? | `wasitme --changed --base HEAD` | [Related test files and selection scope](#run-tests-related-to-changes) |
| Which failures are new on this branch? | `wasitme --only branch-only` | Persistent failures that pass on the base (the branch point by default) |
| Which tests repeatedly pass on retry? | `wasitme history --flaky` | [Candidates across recorded runs](#local-test-history) |
| Which failures look related? | `wasitme --diagnose` | [Error patterns and suggested checks](#group-similar-failures) |
| Which commit introduced the regression? | `wasitme --bisect` | [Last passing and first failing commits per test](#find-the-first-failing-commit) |
| Does my new test catch the bug I just fixed locally? | `wasitme --verify-fix --base HEAD` | [An assertion that fails on `HEAD` and passes locally](#verify-a-fix) |
| What should I share in the PR? | `wasitme --markdown` | [A summary grouped by verdict](#reports-and-ci) |
| Where should an agent start? | `wasitme --agent --base HEAD` | [Priority cases and MCP tools](#codex-and-claude-code) |

By default, WasItMe retries failing files once. If the initial run passes, it skips the baseline. To focus on regressions, run `npx wasitme --base HEAD --only branch-only`. `--only` filters the report. `--fail-on` controls the exit code. [Exit codes and CI policies](#reports-and-ci)

See [compatibility measurements](docs/compatibility.md) for the 792 selected tests from Vue Core, Pinia, Zod, Redux and Playwright examples, including baseline timings and reproduction steps.

</details>

<details>
<summary><strong>Test runners, project settings and diagnostics</strong></summary>

WasItMe detects the runner in the selected package. It checks the start of `scripts.test`, then runner config files or a `jest` field, then declared dependencies. If a step finds multiple runners, choose one with `--runner vitest`, `--runner jest` or `--runner playwright`. With no clues, it falls back to Vitest. Use `wasitme init` to save [project defaults](#project-defaults).

<strong>Filter tests, adjust retries or use a package script</strong>

```bash
wasitme --base-retries 2 --timeout 60    # Up to 3 baseline runs, 60 seconds per run
wasitme --base origin/main -- pnpm test  # Compare with the exact local ref
wasitme --retries 2 -- vitest run src/cart.test.ts -t subtotal
wasitme --base HEAD -- jest src/cart.test.js -t subtotal
wasitme --runner jest -- npm test -- src/cart.test.js
```

A direct `-- jest`, `-- playwright test` or `-- vitest run` selects that runner. Put file filters before runner flags so retries can replace them. The integration tests use Jest 30.5.2, Playwright Test 1.66.1 and Vitest 4.1.12. For project runs, JSON reports identify the selected `runner` as `jest`, `playwright` or `vitest`.

Jest runs with `--ci` to avoid creating new snapshots. Use a single-run command and let WasItMe manage the reporter and output file. Watch mode, snapshot updates and Jest's `--onlyChanged` conflict with the comparison. Pass `--changed` to WasItMe before the separator.

Pass `-- npm test`, `-- pnpm test` or `-- yarn test` if the script runs the tests once and forwards arguments. WasItMe recognizes a `test` script starting with `vitest`, `jest` or `playwright test`. For a wrapper or environment prefix, select the runner explicitly, for example `wasitme --runner jest -- pnpm test`.

### Playwright Test

Try `npm run demo -- --runner playwright --diagnose` in the WasItMe source checkout. The cart example uses the test runner and needs no browser. For browser tests, prepare the target project's `@playwright/test`, browsers and services as you would for a regular test run.

```bash
wasitme --base HEAD -- playwright test tests/cart.spec.ts --project=chromium -g subtotal
wasitme --changed --runner playwright --record
wasitme --verify-fix --base HEAD --runner playwright -- npm test
```

Use unique project names. Reports distinguish projects and nested suites, and reruns target the file, project and title. WasItMe manages retries, the JSON reporter and temporary output, disables snapshot updates and treats expected failures as skipped. A missing browser yields an incomplete comparison. UI mode, sharding, custom reporters and runner retry flags conflict with comparison. Use `runner: playwright` in the Action or `"runner": "playwright"` in the project config.

### Diagnose a project

Run `wasitme doctor` from the target project, or `wasitme doctor --workspace @shop/web --runner jest --base HEAD --json` for a specific comparison. It checks the platform, Git root, configuration, baseline ref, selected directory, installed runner entry point and declared local dependency links. It reads the current project without starting tests or creating a checkout. The actual comparison checks manifests and lockfiles against the baseline.

Doctor returns 0 when every check passes and 2 on a failed check. Its JSON contains `version`, `exitCode` and `checks` with `name`, `ok` and `message`. Test reports have their own versioned schema.

| Failed check | Next step |
| --- | --- |
| `configuration` | Correct the named option in `wasitme.config.json` or try `--no-config`. |
| `baseline` | Fetch the target history, then check the exact ref with `--base`. For local edits use `--base HEAD`. |
| `runner` | Check the runner selection and install the project's test dependencies. |
| `dependencies` | Check installed workspace links and the package named in the diagnostic. |

## Project defaults

Run `wasitme init` in a terminal to choose a runner, base, retry count and failure policy. Review the JSON before confirming. The command creates `wasitme.config.json` at the Git root, including when invoked from a subpackage. It protects existing files and links. To preview settings even if a file exists, use `--dry-run`.

```bash
wasitme init --dry-run --json
wasitme init --yes --runner vitest --retries 2 --retry-workers auto
```

`--yes`, `--json`, `--dry-run` and redirected input or output skip the prompts. Detection checks the root first, then workspace members if the root has no clues. When detection finds zero or multiple candidates, supply `--runner`. JSON includes `path`, `config` and `written` on success. Errors return `error` and exit 2.

All settings are optional and apply to subpackages too. For editor completion, set `$schema` to the [configuration schema](docs/config.schema.json), for example `"$schema": "./node_modules/wasitme/docs/config.schema.json"` for a project-local install.

```json
{
  "runner": "vitest",
  "base": "origin/main",
  "retries": 2,
  "retryWorkers": "auto",
  "baseRetries": 1,
  "timeout": 60,
  "failOn": "branch-only,unknown"
}
```

CLI flags and Action inputs override these defaults. A direct `jest`, `playwright` or `vitest` command selects its own runner. Omit `base` for automatic merge-base selection. Verification ignores the configured `failOn` and uses its own exit rules. Use `--no-config` to bypass the file for one run.

</details>

<details>
<summary><strong>Changed files, workspaces and performance</strong></summary>

## Run tests related to changes

Try `npm run demo -- --changed` in the WasItMe source checkout. Editing `cart.js` selects `math.test.js`, which imports it. The unrelated failure in `tax.test.js` stays outside the run.

```bash
wasitme --changed --base HEAD
wasitme --changed --bisect -- vitest run src/cart.test.ts
wasitme --changed --verify-fix --base HEAD -- jest -t subtotal
wasitme --changed --workspace @shop/web --json -- pnpm test
```

WasItMe resolves the base before running tests. By default it compares the branch point with the current working tree, including staged, unstaged and non-ignored untracked files. Use `--base HEAD` for local edits. The initial run uses Vitest's `--changed`, Playwright's `--only-changed` or Jest's `--changedSince` with the resolved SHA. Retries, baseline runs and bisection target the files selected for comparison. Jest accepts `-t` for names here. Positional paths disable its change filter, so choose either `--changed` or explicit Jest paths.

| JSON `changed.mode` | Scope |
| --- | --- |
| `related` | The runner uses its dependency graph to select test files. Dynamic imports and files read at runtime can escape detection. Omit `--changed` for a full check. |
| `full` | WasItMe keeps your workspace and runner filters and runs that whole scope. See `changed.reason` for the cause, such as deleted files, shared configuration, Git-quoted paths, a base outside the ancestry of `HEAD` or changes outside a Jest or Playwright package. |
| `none` | The working tree matches the base. WasItMe skips the runner. |

`changed.files` lists paths relative to the Git root. `changed.testFiles` lists files with reported cases relative to the runner directory. A clean diff or a successful selection with zero related tests exits 0 in attribution mode. `--verify-fix` requires executed cases and exits 2 for either empty result. In GitHub Actions, use `changed: 'true'` and read `changed-mode` alongside `total`.

## npm and pnpm workspaces

Run `npm run demo -- --workspace @shop/web` in the WasItMe source checkout. The demo changes the price calculation in `@shop/core`. The unchanged test in `@shop/web` gets 7 locally and 12 on the base. Add `--verify-fix` to try a new regression test against the previous implementation.

From your repository, select one package by its exact name or Git-root-relative directory, or run WasItMe from the package directory itself.

```bash
wasitme --workspace @shop/web --base HEAD
wasitme --workspace packages/web --verify-fix --base HEAD -- vitest run cart.test.js
wasitme --workspace @shop/web --json -- pnpm test
```

Test filters and file locations are relative to the selected package. `--report` writes relative to the invocation directory. From the root, omitting `--workspace` uses the runner's root configuration. Unknown or ambiguous selectors exit 2 before tests run.

Declare packages at the Git root using `package.json` workspaces or a `packages` list in `pnpm-workspace.yaml`. WasItMe matches tracked and non-ignored manifests using Git globs such as `packages/*`, `apps/**` and `!apps/legacy`. Non-nested brace alternatives such as `{apps,packages}/*` expand to at most 256 paths per pattern. Quote these in pnpm block or single-line lists. Use one workspace root and plain YAML paths. Dependencies installed at intermediate directories are resolved for each package.

### Timing and repeated comparisons

Run `wasitme --workspace @shop/web --base HEAD --timings --cache` twice while investigating a failure. `--timings` adds workspace discovery, Git operations, dependency preparation, test overlays and cleanup to the runner timings in terminal, Markdown and JSON (`stages`). Only executed stages appear. Combine it with `--quiet` for a short summary.

`--cache` opts into reusing workspace dependencies for the same baseline commit. Each comparison starts with a fresh Git checkout. WasItMe checks the manifests and lockfiles, compares file bytes and permissions, removes stale entries and rebuilds links. Files larger than 2 MiB are copied again to bound memory use. JSON reports `cache.reusedFiles` and `cache.copiedFiles` when the workspace cache runs.

One dependency tree per repository stays under `wasitme-v1-<uid>` in the system temporary directory. Run `wasitme cache status` to see the saved file count and logical bytes, or `wasitme cache clear` to remove this repository's saved entry. An active comparison owns a separate directory and can save a fresh entry on completion.

During `--bisect --cache`, each compatible probe can reuse the base's dependency tree after the same checks. Cache counts include all checkouts in this comparison. Each probe still runs the tests on its own source revision.

```bash
wasitme --retry-workers auto --timings
wasitme --retry-workers 2 --cache --bisect --workspace @shop/web
```

`--retry-workers` requests a native worker limit for retries, baseline checks and bisect probes. `auto` uses Node's available parallelism. A positive integer sets a specific limit. Both are capped by the number of remaining test files on each pass. The initial run uses the project's settings. Omit this option to use the runner's defaults throughout, especially with scripts that set worker flags or Jest's `--runInBand`. Check `stages[].workers` in JSON or `--timings` for each requested limit. Configuration uses `retryWorkers` and the Action accepts `retry-workers`.

`npm run bench` measures default and warm-cache checkout preparation, cleanup and disk usage across five revisions with 32 packages and 4,096 dependency files in npm and pnpm layouts. It also compares one-worker and automatic Vitest retry times across four independent 250 ms test files. Each result is the median of five runs.

</details>

<details>
<summary><strong>Find the first failing commit and verify a fix</strong></summary>

## Find the first failing commit

Run `npx wasitme demo --bisect --quiet`. The fifth of eight commits changes multiplication to addition. WasItMe checks four commits to locate the change. Commit IDs vary between runs.

```text
Bisect  4 of 8 first-parent commits checked
Branch only  1
  cart total  ·  math.test.js:5
    Last good  3943b745
    First bad  db39e2a3
    Commit  Add price and quantity in the cart total
    Author  WasItMe Demo
```

In your project, choose a passing revision on the first-parent history of `HEAD`. The examples assume `HEAD~8` passed. Inspect the change with `git diff <last-good> <first-bad>` using the two IDs from your report.

```bash
wasitme --bisect --base HEAD~8 -- vitest run src/cart.test.ts -t subtotal
wasitme --bisect --base HEAD~8 --apply-tests-to-base --json -- jest src/cart.test.js
```

Only `branch-only` failures enter the search. WasItMe retests committed `HEAD` in a temporary checkout, then searches each case separately and shares runs across cases. The base and each usable revision must agree across at least two runs. Increase `--base-retries` for more checks. For a new regression test, `--apply-tests-to-base` copies the current test into each checkout. Run `--verify-fix` separately.

The search assumes one transition from passing to failing with the same normalized error. A merge can be the first failing commit on this path. If the issue disappeared and returned, narrow the range to the latest known pass. In JSON, `bisect.checkedCommits` counts distinct revisions attempted out of `bisect.commitCount`, excluding the base. Read `failures[].bisect.probes` and the per-test status.

| Status | Evidence |
| --- | --- |
| `found` | `lastGood` and `firstBad.sha` are adjacent. Inspect `firstBad.subject` and `firstBad.author`. |
| `working-tree` | The test passed on committed `HEAD`. Check local edits and environment differences. |
| `inconclusive` | Check `reason`, `lastGood` and any `knownBad`. The search observed conflicting results or could not establish the boundary. |

Missing tests, different failures and incompatible dependency inputs can leave gaps. The search tries nearby commits and stops after eight skipped revisions per test. An inconclusive search adds a diagnostic and exits 2. Completed searches follow `--fail-on`.

If `--bisect` reports a first-parent error, run `git log --first-parent --oneline` and choose a passing commit from that list. Fetch more history if the checkout is shallow. Using `--base HEAD` only checks local edits because the range contains no earlier commits.

## Verify a fix

Run `npx wasitme demo --verify-fix`. The old cart adds the price and quantity. For two items at two dollars each, both formulas give the same total. The new test uses four items at three dollars each. It gets `7` on the base and `12` after the fix.

In your project, select the regression test and the revision that contains the bug.

```bash
wasitme --verify-fix --base HEAD -- vitest run src/cart.test.ts -t subtotal
wasitme --verify-fix --base HEAD -- jest src/cart.test.js -t subtotal
wasitme --verify-fix --base HEAD^ --base-retries 1 --json -- vitest run src/cart.test.ts
```

`--verify-fix` retries every initially executed case, including passes, and copies the selected test files into the temporary checkout. `--apply-tests-to-base` alone keeps the usual failure attribution and copies only files with persistent failures. Both options support standalone `*.test.*` and `*.spec.*` files with JS or TS extensions (including JSX, TSX and CJS/ESM variants). Linked paths and other file names produce an `apply-tests` diagnostic. Source, fixtures and test helpers come from the base.

| Base | Current | Verification verdict |
| --- | --- | --- |
| Assertion failed | Passed | `verified-fix` |
| Passed | Passed | `not-reproduced` |
| Assertion failed | Failed | `still-failing` |
| Passed | Failed | `introduced-failure` |
| Incomplete or inconsistent comparison | | `unknown` |

Jest also supports JS and TS test files inside `__tests__` directories. Verification requires explicit `AssertionError:` messages from Vitest, structured `matcherResult` evidence from Jest or a single clear `expect(...).to...` assertion from Playwright. A missing import, baseline runtime exception, skipped retry, inconsistent baseline or internal Jest retry yields `unknown`. Initially skipped cases include those excluded by `-t` and are outside the comparison. An entirely skipped run exits 2.

Verification exits **0** when at least one fix is verified and all other executed cases pass on both sides. Exit **1** means no fix was reproduced or a current failure remains. Exit **2** takes precedence for incomplete comparisons and operational errors.

JSON lists copied paths in `appliedTests`. For verification, read `verification` and `exitCode`. Each entry includes `runs.current`, `runs.base` and `reproduce`. The v1 `summary` and `failures` still describe initial failures. `--only` and `--fail-on` are available only for attribution.

</details>

<details>
<summary><strong>Track flaky tests and group similar failures</strong></summary>

## Local test history

Try `npm run demo -- history --flaky` in the WasItMe source checkout. The demo records two runs in a temporary repository. In both runs, `cold cache` fails once and passes on retry. The demo removes its history on exit.

In your project, add `--record` to each run you want to save. Query the history from any directory in the repository.

```bash
wasitme --record --base HEAD
wasitme history
wasitme history --flaky
wasitme history --regressions --limit 5 --json
wasitme history --trend --limit 10
wasitme history clear  # Delete this repository's recorded runs across all worktrees
```

- `history` shows recent runs, newest first. `--regressions` lists each `branch-only` occurrence with its commits and, when available, the first failing commit found by `--bisect`.
- `--flaky` groups by runner, Git-root-relative file and full test name. A candidate needs `retry-passed` in at least two separate recorded runs. The count measures how many runs showed this pattern. Test selection can vary between runs, so a failure rate cannot be inferred.
- `--trend` shows branch-only counts for the latest N records in chronological order, including zeroes. Check the runner, package, mode and test totals when comparing runs.
- `--limit N` sets the number of rows displayed after aggregation (default 10). `history --json` returns a separate v1 object with `view`, `recordedRuns` and the matching array (`runs`, `flaky`, `regressions` or `trend`). `history clear --json` returns the number removed in `cleared`.

WasItMe keeps the latest 100 summaries under `<git-common-dir>/wasitme-history-v1`. Linked worktrees share the history. Separate clones have independent histories. Records include commit IDs, run settings, counts, duration, exit code, diagnostic codes and failure paths, names and verdicts before `--only` filtering. Raw errors, logs and command arguments are omitted. A successful write adds `recordedAt` to the test JSON. A write failure preserves the analysis and returns exit 2 with a `history-write` diagnostic.

## Group similar failures

```bash
wasitme --diagnose --html findings.html
wasitme --diagnose --only branch-only,unknown --json
```

`--diagnose` groups initial failures after `--only`, largest groups first. Open **Failure patterns** in the HTML report to jump to individual cases. Suggestions use the error category, verdicts, changed lines and any shared first failing commit. Check the individual evidence before inferring a shared cause. The original verdicts still drive the exit policy.

JSON `diagnosis[].members` contains zero-based indexes into `failures`. `match` is `exact`, `normalized` or `single`. Normalization ignores ISO timestamps and UUIDs in non-assertion messages, preserving assertion values, status codes and ports. Missing messages stay separate. Set `diagnose: 'true'` in the Action to include the groups in the summary.

</details>

<details>
<summary><strong>Terminal, HTML and JSON reports · CI exit codes</strong></summary>

## Reports and CI

Run `npx wasitme demo -i` to browse the example or `wasitme -i` to inspect your project. Enter `/tax` to search by name, file or verdict and `/` to reset. Enter a case number to see attempts, errors and a rerun command. Press `q` or Enter to exit. Browsing requires a terminal and standard output mode. It respects `--only` and reads the completed report.

Try `npx wasitme demo --html report.html`. Open the standalone file offline to search by name or file, filter verdicts, inspect attempts and copy a rerun command. Add `--bisect` to see the first failing commit. In your project, use `wasitme --record --html history.html` to include retry counts from local history. The report contains errors and command arguments. Review it before sharing. Paths are relative to the invocation directory and must be new.

```bash
wasitme --only branch-only,unknown        # Focus on failures that need investigation
wasitme --fail-on branch-only             # Gate CI on regressions and operational errors
wasitme --fail-on branch-only,unknown     # Also block inconclusive comparisons
wasitme --verbose                         # Show stage timings and full normalized errors
wasitme --quiet --no-color                # Print a plain summary without progress
wasitme --markdown                        # Print a PR summary without raw errors
wasitme --report findings.md -- npm test  # Also save Markdown to a new file
wasitme --html report.html --json > results.json
wasitme --json > results.json             # Capture the base SHA, retries and errors
```

Progress goes to stderr. Use `--github` inside an Actions step for the summary, annotations and output files described below.

- `--only` accepts `branch-only`, `also-on-base`, `retry-passed` and `unknown`. It filters terminal, HTML, Markdown and JSON details. Exit codes use the complete analysis. Filtered JSON includes `totalFailures` and `only`.
- `--quiet` suppresses progress and shortens the terminal report. `--verbose` expands it with attempt timings and distinct errors. Choose one. `--no-color` disables terminal colors. Redirected reports are plain text.
- JSON records total `durationMs` and, when a comparison runs, `baseRef` and `baseMode`. Each failure includes a `reproduce` argument array. When available, `line`, `column`, `locationKind` and `failureLine` identify source positions. `fileChange` describes the file, `previousFile` records a rename, and `changedLines` lists only the reported positions touched by the diff.
- JSON includes `stages` with the elapsed time of each runner invocation. Each failure lists its observations in `runs.current` and `runs.base`, including status, normalized error and assertion duration in milliseconds when available. For inconclusive results, check `reasonCode` and `reason`. The top-level `problems` array contains diagnostics.
- Suite errors affect the corresponding file. Duplicate names trigger exit 2 only when a comparison needs that identity, including passing cases in fix verification. Other unique failures remain comparable. Global errors stop the comparison.
- `--timeout` limits each runner invocation separately, including retries and baseline checks. Use whole seconds from 1 to 2147483. By default there is no WasItMe time limit. A timeout, SIGINT or SIGTERM during a test run stops the runner process group and triggers worktree cleanup.

Failure attribution defaults to `--fail-on any`. To gate on specific verdicts, use a comma-separated list of the same names as `--only`. The policy evaluates all failures, including hidden ones. With `--fail-on branch-only`, an existing failure, retry pass or missing baseline test can coexist with exit 0.

| Exit | Meaning |
| --- | --- |
| `0` | No selected failures and no operational errors. |
| `1` | A selected failure occurred. The default includes retry passes. |
| `2` | A selected `unknown` or any operational error, including invalid arguments, suite errors or failed report writes. Takes precedence over 1. |

### Compare reports

```bash
wasitme --save-json before.json
wasitme --previous before.json --save-json after.json --html comparison.html
```

Use the same test scope for both runs. `--previous` requires a v1 test report with the same runner, workspace path and verification mode. The `delta` object subtracts the earlier summary from the current one before any display filtering. Counts describe the selected tests, so a decrease can reflect a change of scope. The current run determines the failure policy. Store JSON artifacts alongside the workflow run and restore the previous one before comparison.

### JSON protocol

`--json` emits one JSON object on stdout. Check `schemaVersion` before consuming the report. Version 1 supports additive fields and diagnostic codes. Consumers should tolerate unfamiliar ones. [JSON Schema (2020-12)](docs/report.schema.json)

- `summary` always counts the complete initial run. `failed` equals `branchOnly + alsoOnBase + retryPassed + inconclusive`. Check `summary.failed` alongside `exitCode` and the `failOn` list. An invalid option set yields an empty policy list.
- `diagnostics` contains operational issues with `code`, `stage`, `message` and optional `file` and `name`. For example, a `suite-error` can affect a single file, a `timeout` identifies the interrupted stage, and `base-resolution` indicates an unavailable ref. Each diagnostic also appears in `problems` as text. An inconclusive comparison can have a failure-level `reasonCode` with no operational issue.
- Treat `reproduce` as an argument vector. Review it, then run the executable with the remaining elements as separate arguments. When `workspace` is present, use `workspace.cwd` relative to the original invocation directory. `workspace.path` is relative to the Git root and `workspace.name` is the package name when available.

</details>

<details>
<summary><strong>GitHub Actions · PR checks and comments</strong></summary>

### Local GitHub Action

For an npm project with a committed lockfile, save this workflow as `.github/workflows/wasitme.yml`. It installs WasItMe alongside your checkout and compares the PR merge commit with the PR base. New regressions, inconclusive comparisons and operational errors fail the check.

```yaml
name: WasItMe
on: pull_request
permissions:
  contents: read
jobs:
  compare:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          path: app
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: npm ci
        working-directory: app
      - name: Install WasItMe
        run: npm install --prefix wasitme-tools --ignore-scripts --no-save wasitme@1.13.0
      - name: Compare tests with the PR base
        id: regression
        uses: ./wasitme-tools/node_modules/wasitme
        with:
          working-directory: app
          base: ${{ github.event.pull_request.base.sha }}
          fail-on: branch-only,unknown
          timings: 'true'
```

For a workspace, add `workspace: '@shop/web'` under `with`. To select a test file, add `command: '["vitest", "run", "cart.test.js"]'`. If you check out WasItMe separately into `wasitme`, skip the install step and use `uses: ./wasitme`.

Set `bisect: 'true'` to include first failing commits in annotations and the summary. For verification, use `verify-fix: 'true'` with a regression test and omit `fail-on`. See [all inputs](action.yml) and the CI example in `.github/workflows/test.yml` in the source checkout.

When GitHub checks out the PR merge commit, its first parent is the PR base. Bisection over that range has just one candidate, the merge itself. To search individual PR commits, check out `github.event.pull_request.head.sha` and set `base` to a passing commit on its first-parent history.

The Action writes a Markdown step summary and annotates the assertion or test definition. Failures selected by policy are errors and other attributed failures are warnings. Read `steps.regression.outputs.exit-code` alongside `failed`, `total`, `branch-only`, `also-on-base`, `retry-passed`, `inconclusive`, `verified-fixes` and `base-sha`. The step fails on exit 1 or 2. Use `if: always()` on a follow-up step to inspect outputs after failure.

Use `save-json` and `html` to write new files relative to `working-directory`. Set `previous` to a restored JSON report to populate `branch-only-delta` and include the change in the step summary.

For trusted same-repository `pull_request` workflows on GitHub.com, grant the job `pull-requests: write` alongside `contents: read`. Add the following inputs under `with` in a single job per PR. WasItMe creates or updates one marked GitHub Actions bot comment, skips forks and other events, and exits 2 on API errors. Serialize concurrent runs for the same PR to avoid racing updates.

```yaml
pr-comment: 'true'
github-token: ${{ github.token }}
```

</details>

<details>
<summary><strong>Codex and Claude Code · Skills, MCP and compact reports</strong></summary>

## Codex and Claude Code

After a project install, copy `node_modules/wasitme/skills/wasitme/SKILL.md` into the target project as `.agents/skills/wasitme/SKILL.md` for Codex or `.claude/skills/wasitme/SKILL.md` for Claude Code. In a new session, invoke `$wasitme` or `/wasitme` and describe the test scope and revision.

Example guidance for `AGENTS.md` or `CLAUDE.md`

> When tests fail after local edits, run `wasitme --base HEAD --agent` and add `--runner jest` or `--runner playwright` as appropriate. Read the report even on a nonzero exit. Inspect branch-only failures first, flag incomplete evidence and rerun the affected tests after a fix.

### Compact output

```bash
wasitme --base HEAD --agent --save-json full.json
wasitme --verify-fix --base HEAD --agent -- vitest run src/cart.test.ts -t subtotal
```

`--agent` writes a single JSON line. `failed`, `branchOnly`, `existing` (also on base), `retryPassed` and `unknown` count all initial failures, even with `--only`. Inspect `exitCode`, `diagnostics` and `changed.mode` when present. `suggestedFocus` lists locations from the priority cases. Check `verification` for counts by fix verdict and `cases[].bisect.firstBad` for the first failing SHA.

The compact view includes up to ten cases and five diagnostics. `omittedCases` and `omittedDiagnostics` count further entries. Names and messages longer than 240 characters end in `…`. Use `--save-json` with a new path for the v1 report from the same run, including attempts, errors and requested timings or diagnosis. Omit `--only` to retain every failure.

### MCP over stdio

Choose the command for your client. Launch the server in the trusted project under test. The runner executes code from that checkout and the chosen Git revisions. For a global install, replace `npx -y wasitme@1.13.0 mcp` with `wasitme mcp`.

```bash
codex mcp add wasitme -- npx -y wasitme@1.13.0 mcp
claude mcp add --transport stdio wasitme -- npx -y wasitme@1.13.0 mcp
```

| Tool | Example arguments | Result |
| --- | --- | --- |
| `check_failures` | `{"base":"HEAD","changed":true}` | Local regressions, existing failures, retry passes and gaps |
| `verify_fix` | `{"base":"HEAD","workspace":"@shop/web"}` | Verification against the revision with the bug |
| `find_regression` | `{"base":"HEAD~8"}` | Bisection from a required known passing first-parent ancestor |
| `get_flaky_tests` | `{"limit":5}` | Retry passes in at least two recorded runs, from local history |
| `get_test_summary` | `{"runner":"jest"}` | Fresh comparison with counts and diagnostics |

All tools except `get_flaky_tests` start tests and accept `base`, `workspace`, `runner`, `changed`, `retries`, `baseRetries`, `timeout` (seconds per invocation) and `record`. Set `record: true` to save history. `applyTestsToBase` overlays failing test files for attribution and bisection. Use the CLI for runner-specific flags and file filters. Each stdio connection runs one tool at a time. Cancellation stops the runner and releases the checkout. Test failures return a report with `exitCode`. Invalid arguments and operational diagnostics set `isError`.

### Report size

For the four-case demo on Node 24, the compact view used **79–84% fewer tokens** than minified v1 JSON. These measurements cover the CLI payload only. Each cell gives UTF-8 bytes / tokens, using `tiktoken` 0.14.0 with `o200k_base` and trimmed outer whitespace.

| Runner | v1 JSON | Minified v1 | `--agent` |
| --- | ---: | ---: | ---: |
| Vitest | 5,157 / 1,429 | 3,254 / 932 | 631 / 193 |
| Jest | 5,465 / 1,505 | 3,526 / 1,008 | 628 / 189 |
| Playwright Test | 5,934 / 1,680 | 3,959 / 1,175 | 635 / 190 |

Run `npm run --silent demo -- --runner vitest --agent --save-json full.json > agent.json` in the source checkout. Repeat with `jest` and `playwright` using fresh paths. Minify with `JSON.stringify(JSON.parse(text))`. Commit IDs and timings vary per run.

</details>

<details>
<summary><strong>Dependency requirements and checkout isolation</strong></summary>

## Scope and Safety

Single-package comparisons share installed `node_modules` via symlinks. For workspaces, WasItMe clones installed dependencies into the temporary checkout and redirects internal links to the baseline packages. This also isolates peer imports through third-party packages. Large installations can require extra time and temporary disk space. WasItMe never installs packages or builds missing outputs.

Workspace membership, dependency inputs, scripts and lockfiles must match across revisions, including sibling packages. Use installed links for `workspace:` dependencies. Injected copies, `file:`, `link:` and `portal:` dependencies block the comparison. Check `diagnostics` on exit 2.

Use trusted revisions. When the Git metadata directory is read-only, WasItMe checks out the requested commit in a temporary local clone that reads the original Git objects. Both checkout modes share your local environment, installed packages and any external services the tests use.

</details>

<details>
<summary><strong>Contributing · Tests and packaging</strong></summary>

## Contributing

From the root of a WasItMe source checkout, install the development dependencies and run the checks.

```bash
npm ci
npm test              # CLI, Git comparisons, runners and MCP
npm run test:package  # Test npx, global and project installs from the tarball
```

Use `node bin/wasitme.js demo` to try a local change to the bundled demo. The development scripts also cover individual test runners, workspaces and local history.

```bash
npm run demo                         # Vitest
npm run demo -- --only branch-only
npm run demo -- --runner jest
npm run demo -- --runner playwright
npm run demo -- --workspace @shop/web
npm run demo -- history --flaky
npm run --silent demo -- --base-retries 2 --json
```

To try the checkout in another project, use `npm link` or run `node /path/to/WasItMe/bin/wasitme.js --base HEAD` from that project. For a bug report, include the command, runner version, Git baseline and expected and observed verdicts. A small reproduction helps us check the fix.

Use `npm pack` for local documentation links or `npm run pack:release` for links to versioned npm files.

</details>

## License

[MIT](LICENSE) © WasItMe contributors
