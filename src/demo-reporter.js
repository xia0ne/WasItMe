// The bundled cart uses only synchronous, top-level node:test cases.
export default async function* reporter(events) {
  const tests = [];
  for await (const { type, data } of events) {
    if (type !== "test:pass" && type !== "test:fail") continue;
    const error = data.details.error?.cause;
    const assertionFailure = error?.code === "ERR_ASSERTION";
    if (type === "test:fail" && !assertionFailure) throw error ?? data.details.error;
    tests.push({
      file: "math.test.js", name: data.name, line: data.line, locationKind: "definition",
      status: assertionFailure ? "failed" : "passed", durationMs: data.details.duration_ms,
      assertionFailure, error: assertionFailure ? `AssertionError: expected ${error.actual} to be ${error.expected}` : "",
    });
  }
  yield JSON.stringify(tests);
}
