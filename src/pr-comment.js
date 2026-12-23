import { readFileSync } from "node:fs";

const marker = "<!-- wasitme:pr-summary -->\n";

function commentBody(markdown, token) {
  // Preserve the report's code tags and headings. Test names must not turn
  // into mentions, Markdown images or links. Truncate between complete lines.
  let body = marker;
  for (const line of markdown.replaceAll(token, "***").split("\n")) {
    const safe = line.replace(/<\/?code>|[<>@\[\]\\\x60]/g, (part) =>
      part.length > 1 ? part : "&#" + part.charCodeAt(0) + ";",
    );
    if (body.length + safe.length > 65000) return body + "\nSummary truncated. See the workflow run for details.";
    body += safe + "\n";
  }
  return body.trimEnd();
}

// Capture the destination before launching any project code.
export function prepareComment(token) {
  if (process.env.GITHUB_EVENT_NAME !== "pull_request") return;
  const repo = process.env.GITHUB_REPOSITORY;
  let pr;
  try {
    pr = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")).pull_request;
  } catch {
    throw new Error("Cannot read the GitHub pull request event.");
  }
  if (!/^[\w-]+\/[\w.-]+$/.test(repo) || !Number.isSafeInteger(pr?.number) || pr.number < 1 ||
      pr.base?.repo?.full_name !== repo) {
    throw new Error("Invalid GitHub pull request or repository.");
  }
  if (pr.head?.repo?.full_name !== repo) return;
  if (!token?.trim()) throw new Error("PR comments require github-token with pull-requests: write.");
  if (process.env.GITHUB_API_URL !== "https://api.github.com") {
    throw new Error("PR comments require GitHub.com.");
  }

  return (markdown) => upsertComment(markdown, token, repo, pr.number);
}

async function upsertComment(markdown, token, repo, number) {
  const issues = "https://api.github.com/repos/" + repo + "/issues/";
  const comments = number + "/comments";
  const body = commentBody(markdown, token);
  async function request(method, path) {
    let response;
    try {
      response = await fetch(issues + path, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
          "X-GitHub-Api-Version": "2026-03-10",
        },
        body: method === "GET" ? undefined : JSON.stringify({ body }),
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
    } catch (error) {
      // Transport errors can include the request's authorization header.
      const reason = error.name === "TimeoutError" ? "timed out" : "failed";
      throw new Error("GitHub PR comment " + method + " " + reason + ".");
    }
    if (!response.ok) {
      throw new Error("GitHub PR comment " + method + " returned HTTP " + response.status + ".");
    }
    if (method === "GET") {
      const page = await response.json().catch(() => null);
      if (!Array.isArray(page)) throw new Error("Invalid GitHub comment list.");
      return page;
    }
  }

  for (let page = 1; page <= 10; page++) {
    const list = await request("GET", comments + "?per_page=100&page=" + page);
    const existing = list.find((item) => item.user?.type === "Bot" && item.user.login === "github-actions[bot]" &&
      item.body?.startsWith(marker));
    if (existing) {
      if (!Number.isSafeInteger(existing.id) || existing.id < 1) throw new Error("Invalid GitHub comment ID.");
      if (existing.body !== body) await request("PATCH", "comments/" + existing.id);
      return true;
    }
    if (list.length < 100) {
      await request("POST", comments);
      return true;
    }
  }
  throw new Error("Stopped after scanning 1000 PR comments to avoid posting a duplicate.");
}
