# WasItMe 1.10 compatibility measurements

Five pinned upstream projects supplied 792 selected test cases. On each of two Node versions, a control run passed for each project. Three subsequent comparisons per project identified the seeded pre-existing failure as `also-on-base` and the working-tree regression as `branch-only`. All 30 comparisons matched both expected names and verdicts, with zero extra failures. These are controlled cases within the scopes below.

## Reproduce from the source checkout

Run `npm ci` first. The opt-in check needs Git, npm, curl, du, network access and Chromium for the Playwright example. Use `npx --no-install playwright install chromium --only-shell` or point `WASITME_CHROMIUM` at an installed Chromium executable.

```bash
npm run test:compat
npm run test:compat -- vue pinia zod redux
npm run test:compat -- playwright
node --test test/timeout.test.js
```

The script fetches pinned revisions into temporary directories, prepares a minimal test environment, checks the clean control and commits one fault locally. It then introduces a second fault without committing it. Each comparison runs the CLI with `--base=HEAD --timings --json --quiet --timeout=60`. It checks the case count, diagnostics, exit code, both verdicts, Git diff, status, worktree list and temporary directory cleanup. The script prints one JSON line per project and removes the clones. Source revisions and direct tooling versions are pinned. npm resolves transitive tooling dependencies at install time.

## Scope and adaptations

| Project | Runner | Cases | Scope and injected changes |
| --- | --- | ---: | --- |
| [Vue Core 3.5.25](https://github.com/vuejs/core/tree/25ebe3a42cd80ac0256355c2740a0258cdd7419d) | Vitest 3.2.4 | 458 | Shared and reactivity unit specs, excluding GC, looseEqual and toDisplayString. Change the CSS variable fallback, then the null props result. |
| [Pinia 3.0.4](https://github.com/vuejs/pinia/tree/290db6396e2fb2f628826be3915a6ce32084b9cf) | Vitest 3.2.4 | 194 | The pinia project with coverage and type checking disabled. Change the mapGetters alias, then omit scope disposal. |
| [Zod 4.1.12](https://github.com/colinhacks/zod/tree/3b946107b6c94b2ac8ff9fb451160c34dc4dd794) | Vitest 4.1.12 | 132 | Eight v4 classic TypeScript specs with a source alias. Make positive and negative checks inclusive, one at a time. |
| [Redux 4.2.1](https://github.com/reduxjs/redux/tree/f4b3ab9ac5370c5520d08383c5fc88e1e1c64587) | Jest 30.5.2 | 6 | compose.spec.js using native ESM instead of the upstream build. Break identity for zero functions, then for one function. |
| [Playwright examples](https://github.com/microsoft/playwright-examples/tree/4eb82aedf58321da90332e5f7316b64d5914a6b1) | Playwright Test 1.66.1 | 2 | Chromium fixed time and manual advance scenarios. Use a checksum-pinned local copy of the demo clock, set the wrong fixed hour, then break minute formatting. |

Vue and Pinia use isolated Vitest installs with local package links. Zod links to the checkout's Vitest. Redux and Playwright reuse the WasItMe checkout's installed tools. The original Vitest 3 and 4 scopes include repeated passing names. Earlier versions returned exit 2 on the four green Vue escapeHtml tests and the 132 green Zod cases. Version 1.10 checks ambiguity only for cases selected for comparison, including passing cases in fix verification.

## Timings and checkout footprint

macOS 27.2.1 arm64, npm 11.3.0, Chrome for Testing headless shell 159.0.8154.6. Each cell shows the median of three runs in milliseconds, **Node 22.22.0 / Node 24.0.0**. Total analysis time includes runner invocations, Git operations and cleanup. Fetch, installation and the clean control precede measurement. The CLI dependency cache was off.

| Project | Total | Git checkout | Dependencies | Cleanup | Checkout KiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Vue Core | 3037 / 3616 | 101 / 108 | 180 / 154 | 104 / 100 | 35068 |
| Pinia | 4669 / 5166 | 70 / 66 | 793 / 726 | 336 / 323 | 79628 |
| Zod | 2292 / 1698 | 110 / 100 | 33 / 27 | 48 / 42 | 14556 |
| Redux | 946 / 959 | 76 / 85 | 1 / 1 | 46 / 47 | 8948 |
| Playwright | 6737 / 6599 | 37 / 37 | 1 / 1 | 13 / 13 | 96 |

The last column uses `du -sk` on a separate baseline checkout after dependency preparation. The values matched across both runtimes. Linked directories are excluded, and filesystem clones can share physical blocks. Timings depend on hardware, installed dependencies and runner caches.

## Interruption checks

In a separate Vue experiment, a Node preload delayed only the baseline Vitest process for 12 seconds. Both a four-second timeout and a SIGTERM during that delay produced exit 2 and an unknown verdict, with the original diff and worktree list intact. The local timeout tests also cover SIGINT, an unresponsive worker and a denied process-group signal.
