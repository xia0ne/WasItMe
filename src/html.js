import { randomBytes } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import { changeNote, deltaLine, elapsed, rerunCommand } from "./report.js";

function escape(value) {
  return stripVTControlCharacters(String(value)).replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

const titles = {
  "branch-only": "Branch only", "also-on-base": "Also on base", "retry-passed": "Passed on retry",
  unknown: "Inconclusive", "verified-fix": "Verified fix", "not-reproduced": "Not reproduced",
  "still-failing": "Still failing", "introduced-failure": "Introduced failure",
};

function patterns(report, tests) {
  if (!report.diagnosis?.length) return "";
  // Fix verification also displays initially passing tests in their original order.
  const positions = tests.flatMap((test, i) => test.runs.current[0].status === "failed" ? [i] : []);
  const groups = report.diagnosis.map(({ category, match, members, hint }) => {
    const links = members.map(index => {
      const { file, name } = report.failures[index];
      return `<li><a href="#case-${positions[index]}">${escape(file)} › ${escape(name)}</a></li>`;
    });
    return `<li><strong>${escape(category)} · ${members.length} · ${escape(match)}</strong>
      <div>${escape(hint)}</div><ul>${links.join("")}</ul></li>`;
  });
  return `<details class="patterns"><summary>Failure patterns (${groups.length})</summary>
    <ol>${groups.join("")}</ol></details>`;
}

function comparison(test, cwd, count, index) {
  const evidence = [];
  const errors = new Set();
  const location = [test.file, test.line, test.column].filter(Boolean).join(":");
  if (test.failureLine) evidence.push("Failure at line " + test.failureLine);
  evidence.push(changeNote(test, true), test.reason);
  if (count) evidence.push("Passed on retry in " + count + " recorded runs");
  for (const [label, runs] of [["Current", test.runs.current], ["Base", test.runs.base]]) {
    if (!runs.length) continue;
    evidence.push(label + " · " + runs.map(({ status, durationMs, error }) => {
      if (error) errors.add(error);
      return durationMs == null ? status : status + " (" + elapsed(durationMs) + ")";
    }).join(" → "));
  }
  const trace = test.bisect;
  if (trace) {
    evidence.push("Last good · " + trace.lastGood);
    if (trace.firstBad) {
      const { sha, subject, author } = trace.firstBad;
      evidence.push("First bad · " + sha, subject + " · " + author);
    } else if (trace.status === "working-tree") evidence.push("Working tree only · HEAD passed");
    else evidence.push("Bisect inconclusive · " + trace.reason);
  }
  const command = rerunCommand(test, cwd);
  return `<details id="case-${index}" class="case" data-verdict="${escape(test.verdict)}" ${index === 0 ? "open" : ""}>
    <summary><span><strong>${escape(test.name)}</strong><small>${escape(location)}</small></span>
      <b class="${escape(test.verdict)}">${titles[test.verdict]}</b></summary>
    <div class="body">${evidence.filter(Boolean).map(line => `<div>${escape(line)}</div>`).join("")}
      ${[...errors].map(error => `<pre>${escape(error)}</pre>`).join("")}
      ${command ? `<div class="command"><code>${escape(command)}</code><button>Copy command</button></div>`
        : "See --json for exact rerun arguments containing control characters."}
    </div></details>`;
}

// The browser code is static. Runner output only appears in escaped HTML text.
function controls() {
  const cases = [...document.querySelectorAll(".case")];
  if (!cases.length) return;
  const search = document.querySelector("input");
  const select = document.querySelector("select");
  function filter() {
    const query = search.value.trim().toLowerCase();
    let visible = 0;
    for (const row of cases) {
      row.hidden = (select.value && row.dataset.verdict !== select.value) ||
        !row.querySelector("summary").textContent.toLowerCase().includes(query);
      if (!row.hidden) visible++;
    }
    document.querySelector("output").textContent = visible + " / " + cases.length;
  }
  search.oninput = select.onchange = filter;
  filter();
  for (const link of document.querySelectorAll(".patterns a")) {
    link.onclick = () => {
      search.value = select.value = "";
      filter();
      document.querySelector(link.hash).open = true;
    };
  }
  for (const button of document.querySelectorAll(".command button")) {
    button.onclick = async () => {
      const code = button.previousElementSibling;
      try {
        await navigator.clipboard.writeText(code.textContent);
        button.textContent = "Copied";
      } catch {
        window.getSelection().selectAllChildren(code);
        button.textContent = "Select & copy";
      }
      setTimeout(() => { button.textContent = "Copy command"; }, 2000);
    };
  }
}

const style = `
* { box-sizing:border-box }
body { margin:0; background:#f5f6f8; color:#192434; font:15px/1.55 Inter,system-ui,sans-serif; overflow-wrap:anywhere }
main,header div { width:min(100% - 40px,980px); margin:auto }
header { background:#192434; color:white; padding:18px 0 }
header div,summary,nav,.command { display:flex; align-items:center; gap:14px }
header strong { font-size:20px; letter-spacing:-.8px }
header strong:before { content:'//'; letter-spacing:-2px; color:#77ded0; margin-right:12px }
header span { margin-left:auto; color:#d7e0ed }
main { padding:34px 0 70px }
h1 { font-size:clamp(28px,4vw,42px); line-height:1.15; margin:0 0 12px; letter-spacing:-.04em }
small,code,pre,output { font:13px/1.55 'IBM Plex Mono',ui-monospace,monospace }
small { display:block; color:#586579; margin-top:4px }
section { display:flex; flex-wrap:wrap; gap:10px; margin:25px 0 32px }
section div,details,aside { border:1px solid #dce1e7; background:white; border-radius:10px }
section div { padding:14px 20px; flex:1 1 150px }
section strong { display:block; font-size:30px; line-height:1.25 }
section b { font-size:13px }
.branch-only,.introduced-failure,.still-failing { color:#b02c3a }
.also-on-base,.not-reproduced { color:#315caa }
.retry-passed { color:#935300 }
.unknown { color:#7748b0 }
.verified-fix { color:#087669 }
aside { padding:15px; margin:16px 0; background:#fffaeb }
nav { margin:20px 0 12px; flex-wrap:wrap; gap:8px }
input,select,button { background:white; color:inherit; border:1px solid #cad2dd; padding:9px 12px; font:inherit; border-radius:7px }
input { flex:1; min-width:140px }
output { min-width:70px; text-align:right }
button,summary,select { cursor:pointer }
button:hover,summary:hover { background:#f5f9fd }
details { margin:10px 0; overflow:hidden }
.patterns ol { margin:0 24px 20px; padding-left:20px }
.patterns ul { margin:6px 0 14px; padding-left:15px }
.patterns a { color:#315caa }
.case:target { border-color:#315caa }
summary { padding:18px; list-style:none }
summary::-webkit-details-marker { display:none }
summary:before { content:'›'; font-size:22px; color:#627389 }
details[open]>summary:before { transform:rotate(90deg) }
summary span { flex:1 }
summary b { font-size:13px }
.body { padding:16px 24px; border-top:1px solid #e3e8ed; color:#3d4a60 }
pre,.command { padding:14px; border-radius:7px; white-space:pre-wrap; margin:14px 0 0; background:#f2f4f7 }
pre { color:#843044 }
.command { background:#192434; color:#eff6fb; justify-content:space-between }
code { min-width:0 }
button { flex:none; font-size:13px; background:#30425a; border-color:#56657b }
button:hover { background:#465d7a }
@media(max-width:580px) {
  .command { align-items:flex-start; flex-direction:column }
  summary { gap:9px; padding:12px }
  summary b { max-width:30% }
  .body { padding:12px }
  section div { padding:10px; flex-basis:40% }
  input { flex-basis:100% }
}
`;

export function renderHtml(report, counts) {
  const nonce = randomBytes(16).toString("base64");
  const { summary, verification, workspace, changed } = report;
  const tests = verification ?? report.failures;
  const totals = verification ? { "verified-fix": 0, "not-reproduced": 0, "still-failing": 0, "introduced-failure": 0, unknown: 0 }
    : { "branch-only": summary.branchOnly, "also-on-base": summary.alsoOnBase, "retry-passed": summary.retryPassed, unknown: summary.inconclusive };
  if (verification) for (const test of verification) totals[test.verdict]++;
  const heading = !summary.total && report.problems.length ? "Test run incomplete" :
    summary.failed + " failed / " + summary.total + (summary.total === 1 ? " test" : " tests");
  const context = [report.runner, workspace?.name ?? workspace?.path, elapsed(report.durationMs),
    report.base && "Base " + report.base.slice(0, 8), changed && "Scope · " + changed.mode,
    changed?.reason, report.only && "Showing " + report.only.join(", "),
    verification ? "Fix verification" : "Fail on " + report.failOn.join(", ")];
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<title>WasItMe · ${heading}</title><style nonce="${nonce}">${style}</style></head>
<body><header><div><strong>WasItMe</strong> Test report <span>Exit ${report.exitCode}</span></div></header>
<main><h1>${heading}</h1>${escape(context.filter(Boolean).join(" · "))}
${report.delta ? `<p>${escape(deltaLine(report.delta))}</p>` : ""}
<section>${Object.entries(totals).map(([key, total]) =>
    `<div class="${key}"><strong>${total}</strong><b>${titles[key]}</b></div>`).join("")}</section>
${[...report.problems, report.changeWarning].filter(Boolean).map(message => `<aside>${escape(message)}</aside>`).join("")}
${patterns(report, tests)}
${tests.length ? `<nav><input type="search" placeholder="Search tests or files" aria-label="Search tests or files">
<select aria-label="Verdict"><option value="">All verdicts</option>${[...new Set(tests.map(t => t.verdict))]
    .map(verdict => `<option value="${escape(verdict)}">${titles[verdict]}</option>`).join("")}</select><output></output></nav>` : ""}
${tests.map((test, index) => comparison(test, workspace?.cwd, counts?.get(JSON.stringify([test.file, test.name])), index)).join("\n")}
</main><script nonce="${nonce}">(${controls.toString()})();</script></body></html>\n`;
}
