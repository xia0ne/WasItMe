import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import pkg from "../package.json" with { type: "json" };

const root = join(import.meta.dirname, "..");
const cdn = "https://cdn.jsdelivr.net/npm/" + pkg.name + "@" + pkg.version + "/";
const [preview] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: root }));
const files = new Set(preview.files.map(file => file.path));

// npm readers may have no access to the Git checkout. Only link to packaged files.
function publicLinks(markdown) {
  return markdown.replace(/(\]\(|(?:href|src|srcset)=")(?!https?:|#)([^\s"#)]+)/g, (_, prefix, path) => {
    if (!files.has(path)) throw new Error("Missing package file for documentation link: " + path);
    return prefix + cdn + path;
  });
}

const staging = mkdtempSync(join(tmpdir(), "wasitme-release-"));
try {
  for (const file of files) {
    const source = join(root, file);
    const target = join(staging, file);
    mkdirSync(dirname(target), { recursive: true });
    if (["README.md", "README_CN.md", "CHANGELOG.md"].includes(file)) {
      writeFileSync(target, publicLinks(readFileSync(source, "utf8")));
    } else {
      copyFileSync(source, target);
    }
  }
  const output = execFileSync("npm", ["pack", "--ignore-scripts", "--silent", "--pack-destination", process.cwd()], { cwd: staging });
  process.stdout.write(output);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
