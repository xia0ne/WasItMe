import { createInterface } from "node:readline";
import { clean, testDetails, testLocation } from "./report.js";

export async function terminalSession(action) {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  terminal.on("SIGINT", () => terminal.close());
  const answers = terminal[Symbol.asyncIterator]();
  async function ask(message) {
    terminal.setPrompt(message);
    terminal.prompt();
    const answer = await answers.next();
    if (!answer.done) return answer.value.trim();
  }
  try {
    return await action(ask);
  } finally {
    terminal.close();
  }
}

export async function browse(report) {
  const tests = report.verification ?? report.failures;
  if (!tests.length) return;
  const rows = tests.map((test, index) =>
    clean(`${index + 1}. ${test.verdict} · ${testLocation(test)} › ${test.name}`));
  await terminalSession(async ask => {
    const show = query => {
      const matches = rows.filter(row => row.toLowerCase().includes(query.toLowerCase()));
      console.log(matches.join("\n") || "No matching cases.");
    };
    show("");
    while (true) {
      const answer = await ask("Case number, /search, / for all, q to quit › ");
      if (!answer || answer === "q") return;
      if (answer.startsWith("/")) {
        show(answer.slice(1));
        continue;
      }
      const index = Number(answer) - 1;
      if (!Number.isInteger(index) || !tests[index]) {
        console.log("Choose a case from 1 to " + tests.length + ".");
        continue;
      }
      console.log(rows[index]);
      console.log(testDetails(tests[index], {
        verbose: true, width: process.stdout.columns || 100, cwd: report.workspace?.cwd,
      }).join("\n"));
    }
  });
}
