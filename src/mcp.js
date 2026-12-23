import { fork } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { text } from "node:stream/consumers";
import schema from "../docs/config.schema.json" with { type: "json" };
import pkg from "../package.json" with { type: "json" };

const versions = ["2025-11-25", "2025-06-18"];
const { base, runner, retries, baseRetries, timeout } = schema.properties;
const common = {
  base, runner, retries, baseRetries, timeout,
  workspace: { type: "string", pattern: "\\S", description: "Package name or path from the Git root." },
  changed: { type: "boolean", description: "Select tests related to changes since the baseline." },
  record: { type: "boolean", description: "Save this run to local repository history." },
};
const comparison = {
  ...common,
  applyTestsToBase: { type: "boolean", description: "Copy current failing tests into comparison checkouts." },
};

function tool(name, description, properties, required = []) {
  return { name, description, inputSchema: { type: "object", properties, required, additionalProperties: false } };
}

const tools = [
  tool("check_failures", "Run tests and attribute failures against Git. Use base HEAD for local edits.", comparison),
  tool("verify_fix", "Run current tests against both revisions to verify fixes. Choose a baseline with the bug.", common),
  tool("find_regression", "Run tests and bisect branch-only failures from a known passing first parent to HEAD.", comparison, ["base"]),
  tool("get_flaky_tests", "Read tests that passed on retry in at least two recorded runs, without executing tests.", {
    limit: { type: "integer", minimum: 1, maximum: 100, default: 10 },
  }),
  tool("get_test_summary", "Run a fresh comparison and return counts and diagnostics without individual cases.", comparison),
];

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function argumentsFor({ name, inputSchema }, values) {
  const args = name === "get_flaky_tests" ? ["history", "--flaky", "--json"] : ["--agent"];
  if (name === "verify_fix") args.push("--verify-fix");
  if (name === "find_regression") args.push("--bisect");
  for (const key of inputSchema.required) {
    if (!Object.hasOwn(values, key)) throw new Error("Missing required argument: " + key);
  }
  for (const [key, value] of Object.entries(values)) {
    if (!Object.hasOwn(inputSchema.properties, key)) throw new Error("Unknown argument: " + key);
    const field = inputSchema.properties[key];
    if (field.type === "integer") {
      if (!Number.isInteger(value) || value < field.minimum || value > field.maximum) {
        throw new Error(key + " requires an integer from " + field.minimum + " to " + field.maximum);
      }
    } else if (typeof value !== field.type) {
      throw new Error(key + " requires a " + field.type);
    } else if (field.type === "string" && (!value.trim() || value.includes("\0") || (field.enum && !field.enum.includes(value)))) {
      throw new Error("Invalid value for " + key);
    }
    const flag = "--" + key.replace(/[A-Z]/g, letter => "-" + letter.toLowerCase());
    if (value !== false) args.push(value === true ? flag : flag + "=" + value);
  }
  return args;
}

async function readReport(child, name) {
  // A parent-initiated IPC disconnect can suppress the child's close event.
  const [[code, signal], stdout, stderr] = await Promise.all([
    once(child, "exit"), text(child.stdout), text(child.stderr),
  ]);
  if (!stdout) throw new Error(stderr.trim().slice(-1000) || "WasItMe exited with " + (signal ?? code));
  const report = JSON.parse(stdout);
  if (code !== report.exitCode) throw new Error("Unexpected WasItMe exit status: " + code);
  if (name === "get_test_summary") {
    delete report.cases;
    delete report.omittedCases;
    delete report.suggestedFocus;
  }
  return report;
}

function resultFor(report) {
  return {
    content: [{ type: "text", text: JSON.stringify(report) }], structuredContent: report,
    isError: Boolean(report.error || report.diagnostics?.length),
  };
}

export async function serve() {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let initialized = false;
  let ready = false;
  let active;
  function cancel() {
    if (!active || active.cancelled) return;
    active.cancelled = true;
    if (active.child.connected) active.child.disconnect();
  }
  function shutdown() {
    cancel();
    input.close();
    process.stdin.pause();
  }
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  process.stdout.on("error", shutdown);

  async function call(id, selected, values, respond) {
    if (active) return respond(resultFor({ error: "Another WasItMe tool is running. Retry after it finishes." }));
    try {
      const args = argumentsFor(selected, values);
      const child = fork(new URL("../bin/wasitme.js", import.meta.url), args, { silent: true, execArgv: [] });
      active = { id, child, cancelled: false };
      const report = await readReport(child, selected.name);
      if (!active.cancelled) respond(resultFor(report));
    } catch (error) {
      if (!active?.cancelled) respond(resultFor({ error: error.message }));
    } finally {
      active = undefined;
    }
  }

  function receive(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return failure(null, -32700, "Parse error");
    }
    if (!object(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      return failure(null, -32600, "Invalid Request");
    }
    const { method, id, params = {} } = message;
    if (id === undefined) {
      if (method === "notifications/initialized" && initialized) ready = true;
      if (method === "notifications/cancelled" && active && params?.requestId === active.id) cancel();
      return;
    }
    if (typeof id !== "string" && !Number.isSafeInteger(id)) return failure(null, -32600, "Invalid request ID");
    if (!object(params)) return failure(id, -32602, "Expected object params");
    const respond = result => send({ id, result });
    if (method === "ping") return respond({});
    if (method === "initialize") {
      if (initialized) return failure(id, -32600, "Already initialized");
      if (typeof params.protocolVersion !== "string") return failure(id, -32602, "Expected protocolVersion");
      initialized = true;
      return respond({
        protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
        capabilities: { tools: {} }, serverInfo: { name: pkg.name, version: pkg.version },
      });
    }
    if (!ready) return failure(id, -32002, "Client has not initialized the connection");
    if (method === "tools/list") return respond({ tools });
    if (method !== "tools/call") return failure(id, -32601, "Method not found");
    const selected = tools.find(tool => tool.name === params.name);
    if (!selected) return failure(id, -32602, "Unknown tool");
    if (params.arguments !== undefined && !object(params.arguments)) return failure(id, -32602, "Expected object arguments");
    // Keep reading ping and cancellation messages while the CLI runs.
    void call(id, selected, params.arguments ?? {}, respond);
  }

  input.on("line", receive);
  await once(input, "close");
  shutdown();
  process.off("SIGTERM", shutdown);
  process.off("SIGINT", shutdown);
}

function send(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
}

function failure(id, code, message) {
  send({ id, error: { code, message } });
}
