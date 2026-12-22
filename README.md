<div align="center">
  <h1>WasItMe</h1>
  <p><b>Did my change break this test, or was it already failing?</b></p>
  <p>English · <a href="README_CN.md">中文</a></p>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-22.12%2B-387A4F?style=flat-square&amp;logo=nodedotjs&amp;logoColor=white" alt="Node.js 22.12+" /></a>
  <a href="https://vitest.dev/"><img src="https://img.shields.io/badge/runner-Vitest-6E8427?style=flat-square&amp;logo=vitest&amp;logoColor=white" alt="Vitest" /></a>
  <a href="https://github.com/xia0ne/WasItMe/actions/workflows/test.yml"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-326E99?style=flat-square" alt="macOS and Linux" /></a>
  <a href="package.json"><img src="https://img.shields.io/badge/runtime_deps-0-12524E?style=flat-square" alt="Zero runtime dependencies" /></a>
</div>

<p align="center">
  <img src="docs/hero.svg" width="1000" alt="A detective cat inspects four failures. Only cart total passes on the base and fails here." />
</p>

> 💡 Four tests failed. Start with **cart total**. The tax test already failed on the base, the cache test passed on retry, and the discount test is new. [See the full output](docs/demo.svg).

## Features

- **Compare with Git**: WasItMe runs Vitest against your working tree, including uncommitted edits, then checks persistent failures in a temporary Git worktree. No stashing or branch switching.
- **Retry failing files**: Give a failing test another chance before comparing it with the base. A clean run skips the comparison entirely.
- **See the evidence**: Get a verdict for each failure, a Markdown summary for your PR, or JSON with retry history and errors.

## Quick Start

Requires Node.js 22.12+ and Git on macOS or Linux. This preview runs from source.

**Try the demo**

```bash
git clone https://github.com/xia0ne/WasItMe.git
cd WasItMe
npm ci
npm run demo
```

The demo creates a temporary Git repository, breaks a shopping cart calculation, runs real Vitest tests and cleans up afterward.

To inspect three baseline runs and their timings, try `npm run --silent demo -- --base-retries 2 --json`.

**Use it in your project**

Run `npm link` in the WasItMe checkout. Then, in a single-package Git project with Vitest installed, pick a command:

```bash
wasitme                                  # Compare with the branch point
wasitme --base HEAD                      # Check uncommitted changes
wasitme --base-retries 2 --timeout 60    # Up to 3 baseline runs, 60 seconds per run
wasitme --base origin/main -- pnpm test  # Compare with the exact local ref
wasitme --retries 2 -- vitest run src/cart.test.ts -t subtotal
wasitme --help
```

<details>
<summary><strong>Run without npm link or use a package script</strong></summary>

From the project you want to check, run `node /path/to/WasItMe/bin/wasitme.js`. WasItMe isn't published on npm.

The default command is `vitest run`. You can also pass `-- npm test`, `-- pnpm test` or `-- yarn test` if the script runs Vitest once and forwards arguments. Put file filters before Vitest flags so retries can replace them. Let WasItMe set the reporter and output file.

</details>

## Reading the Results

| Verdict | What happened in the demo |
| --- | --- |
| **Branch only** | `cart total` returned 7 instead of 12 on every local attempt. The same test passed on the base. |
| **Also on base** | `legacy tax rule` failed with the same error on both revisions. |
| **Passed on retry** | `cold cache` passed on the second run. This suggests an intermittent failure. |
| **Inconclusive** | `new discount` didn't exist on the base. Skipped tests and errors that change between runs can also leave the result inconclusive. |

<details>
<summary><strong>How WasItMe selects the base and matches failures</strong></summary>

By default, WasItMe uses the merge base of `HEAD` and the first available ref in this order: `origin/HEAD`, `origin/main`, `main`, `origin/master`, `master`. Use `--base <ref>` to select an exact revision. In shallow CI checkouts, fetch enough history first.

WasItMe retries failing files once by default (`--retries 1` to `5`). The baseline runs once by default. Use `--base-retries 0` to `5` to request additional runs in the same temporary worktree. If a test switches between passing and failing, changes its error, disappears or gets skipped, its verdict is **Inconclusive**.

WasItMe matches tests by relative path and full test name, then compares the first meaningful error message after removing stack frames, terminal colors and checkout prefixes. Matching errors can still have different causes. The baseline runs its own tests.

</details>

## Reports and CI

```bash
wasitme --markdown                        # Print a PR summary without raw errors
wasitme --report findings.md -- npm test  # Also save Markdown to a new file
wasitme --json > results.json             # Capture the base SHA, retries and errors
```

Progress goes to stderr. WasItMe never posts to GitHub.

- JSON includes `stages` with the elapsed time of each runner invocation. Each failure lists its observations in `runs.current` and `runs.base`, including status, normalized error and assertion duration in milliseconds when available. For inconclusive results, check `reasonCode` and `reason`. The top-level `problems` array contains diagnostics.
- Suite errors affect the corresponding file. Duplicate names affect only the ambiguous tests. WasItMe continues comparing other failures and exits with code 2. Global errors stop the comparison.
- `--timeout` limits each runner invocation separately, including retries and baseline checks. Use whole seconds from 1 to 2147483. By default there is no WasItMe time limit. A timeout, SIGINT or SIGTERM during a test run stops the runner process group and triggers worktree cleanup.

| Exit | Meaning |
| --- | --- |
| `0` | No failures. |
| `1` | The initial run failed. Every failure has a verdict, including retry passes. |
| `2` | At least one comparison was inconclusive, the runner failed, or the command was invalid. |

## Scope and Safety

WasItMe shares installed `node_modules` through symlinks. It skips the baseline comparison for declared workspaces, local dependency links or mismatched dependency inputs. Lockfiles and scripts must match. Duplicate test names within a file, setup errors and missing reports can also prevent a reliable comparison.

Use trusted revisions. A worktree separates tracked files, but tests still share your local environment, installed packages and any external services they use.

Run `npm test` in the WasItMe checkout to test the parser and CLI.
