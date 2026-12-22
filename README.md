# WasItMe

**Did my change break this test, or was it already failing?**

WasItMe runs Vitest in your working tree, retries the failing files, then checks persistent failures in a temporary Git checkout. You get a verdict per test without stashing edits or switching branches.

![Four failures, only one exclusive to the branch. The others reproduce on the base, pass on retry, or have no baseline.](docs/demo.svg)

## Try it locally

Use Node.js 22.12+ and Git on macOS or Linux. From this checkout:

```sh
npm ci
npm run demo
```

The demo creates a disposable Git repository and runs real tests against two versions of a shopping cart. No GitHub token or external test project needed.

To use WasItMe in another repo, run `npm link` here, then run any of these from a project with Vitest installed:

```sh
wasitme                                # compare with the branch point
wasitme --base HEAD                    # check uncommitted changes
wasitme --base origin/main -- pnpm test
wasitme --retries 2 -- vitest run src/cart.test.ts -t subtotal
wasitme --report findings.md -- npm test
wasitme --json > results.json
```

You can also run `node /path/to/WasItMe/bin/wasitme.js` directly. This preview isn't published on npm.

## Read the result

| Verdict | What happened |
| --- | --- |
| **Branch only** | The test failed consistently here and passed on the baseline. Start here. |
| **Also on base** | The same test failed with the same normalized error on both revisions. |
| **Passed on retry** | A retry passed locally. This hints at intermittent behavior; the test is still reported as an initial failure. |
| **Inconclusive** | The test was missing or skipped, changed its error, or couldn't be compared safely. |

Matching uses the relative file path, full test name and first meaningful failure message, ignoring stack frames, terminal colors and checkout prefixes. A match is evidence, not proof of a common cause. The baseline runs its own version of the tests. New tests are never copied over.

## Options and automation

- **Baseline:** by default, use the merge base of HEAD and the first available ref among `origin/HEAD`, `origin/main`, `main`, `origin/master` and `master`. `--base <ref>` selects an exact local revision. Fetch enough history first in shallow CI checkouts. Clean runs need no baseline.
- **Retries:** `--retries 1` by default, up to 5. Use `-- vitest run` or a single Vitest script via `-- npm test`, `-- pnpm test` or `-- yarn test`. Put file filters before Vitest flags so retries can replace them. The script must forward arguments and leave reporter selection to WasItMe.
- **Reports:** `--markdown` prints a PR summary without raw errors. `--report <new-file>` writes that summary alongside normal output. `--json` includes the baseline SHA, retry history, errors and diagnostics. Progress goes to stderr. Nothing is posted to GitHub.
- **Exit codes:** `0` no failures, `1` initial failures with complete comparisons (including retry passes), `2` any inconclusive result, runner problem or usage error.

## Scope

Designed for single-package Vitest projects with an existing `node_modules` installation. The CLI has no runtime dependencies. It reuses installed packages via symlinks and refuses comparison for declared workspaces, local package links or differing dependency inputs. Lockfiles and scripts need to match. Duplicate test names within one file, suite setup errors and missing runner reports also make a run inconclusive.

Run only in trusted projects and against trusted revisions. Both versions execute your test code with the local environment and shared dependencies. The temporary checkout isolates tracked files, not external services or test side effects.

Run `npm test` to exercise the parser and CLI against disposable Git repositories.
