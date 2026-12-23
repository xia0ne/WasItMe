import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const cli = fileURLToPath(new URL("../bin/wasitme.js", import.meta.url));

export function fixture(source, runner = "vitest") {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "wasitme sample ")));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const write = (file, text) => writeFileSync(join(cwd, file), text);
  const cleanup = () => rmSync(cwd, { recursive: true, force: true });
  try {
    git("init", "-q", "-b", "main");
    git("config", "user.name", "WasItMe Fixture");
    git("config", "user.email", "fixture@example.invalid");
    const type = runner === "jest" ? "commonjs" : "module";
    const test = { jest: "jest", vitest: "vitest run", playwright: "playwright test" }[runner];
    write("package.json", JSON.stringify({ private: true, type, scripts: { test } }));
    write(".gitignore", "node_modules\n");
    write("math.test.js", source);
    git("add", ".");
    git("commit", "-q", "--no-gpg-sign", "-m", "Baseline");
    git("switch", "-q", "-c", "feature");
    symlinkSync(
      fileURLToPath(new URL("../node_modules", import.meta.url)),
      join(cwd, "node_modules"),
      "junction",
    );
    return { cwd, write, git, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}
