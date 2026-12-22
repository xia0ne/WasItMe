import { stripVTControlCharacters, styleText } from "node:util";

const labels = {
  "branch-only": ["Branch only", "red"],
  "also-on-base": ["Also on base", "cyan"],
  "retry-passed": ["Passed on retry", "yellow"],
  unknown: ["Inconclusive", "magenta"],
};

function clean(text) {
  return stripVTControlCharacters(text)
    .replace(/\p{Cc}+/gu, " ")
    .trim();
}

function code(value) {
  return (
    "<code>" +
    clean(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll("|", "&#124;")
      .replaceAll("`", "&#96;") +
    "</code>"
  );
}

export function render(report, markdown = false) {
  const { failures, total, base, problems } = report;
  const heading =
    !total && problems.length
      ? "WasItMe · Test run incomplete"
      : "WasItMe · " + failures.length + " failed / " + total + (total === 1 ? " test" : " tests");
  const lines = [
    (markdown ? "### " : "") + heading + (base ? " · base " + base.slice(0, 8) : ""),
    "",
  ];
  if (!failures.length && !problems.length) lines.push("No failed tests. No comparison needed.");
  for (const [verdict, [label, color]] of Object.entries(labels)) {
    const group = failures.filter((t) => t.verdict === verdict);
    if (!group.length) continue;
    lines.push(
      markdown
        ? "**" + label + " (" + group.length + ")**"
        : styleText(color, label + "  " + group.length),
    );
    for (const t of group) {
      const id = t.file + " › " + t.name;
      const detail = t.reason ? " (" + t.reason + ")" : "";
      lines.push((markdown ? "- " + code(id) : "  " + clean(id)) + detail);
      if (!markdown && t.error) lines.push("    " + clean(t.error).slice(0, 140));
    }
    lines.push("");
  }
  if (problems.length) {
    if (markdown) lines.push("Analysis incomplete. See the local log for details.");
    else lines.push(...problems.map((message) => "  ! " + clean(message)));
  }
  return lines.join("\n").trimEnd();
}
