import { basename, relative } from "node:path";
import { manifests } from "./dependencies.js";
import { changedFiles, gitRoot, isHeadAncestor } from "./git.js";

// Configuration and setup files can affect suites outside the import graph.
function sharedInput(file) {
  const name = basename(file);
  return manifests.includes(name) || name.endsWith(".snap") ||
    /^(?:.*\.config|tsconfig|jsconfig|\.babelrc|\.env|setupTests|setup|(?:jest|vitest)\.setup)(?:\.|$)/i.test(name);
}

function fallbackReason(base, cwd, runner, files, deleted) {
  if (deleted.length) return "A file was deleted or renamed";
  if (files.some(sharedInput)) return "A shared project input changed";
  // Some runners read newline-delimited Git output and diff base...HEAD.
  if (files.some((file) => /[^ -~]|["\\]/.test(file))) return "Git may quote a changed path";
  if (!isHeadAncestor(base)) return "The baseline is outside HEAD's ancestry";
  if (runner.id === "jest" || runner.id === "playwright") {
    const prefix = relative(gitRoot(), cwd);
    if (prefix && files.some((file) => !file.startsWith(prefix + "/"))) {
      return runner.label + " may miss dependencies outside the selected directory";
    }
  }
}

export function changedScope(base, cwd, runner) {
  const { files, deleted } = changedFiles(base);
  if (!files.length) return { mode: "none", files, testFiles: [] };
  const reason = fallbackReason(base, cwd, runner, files, deleted);
  return { mode: reason ? "full" : "related", reason, files, testFiles: [] };
}
