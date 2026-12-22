# WasItMe releases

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
