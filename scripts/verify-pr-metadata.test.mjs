import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./verify-pr-metadata.mjs", import.meta.url));
const repo = { id: 1307335512, full_name: "FantasticDevHQ/repo-gates" };
const body = `## Summary

Fixes FORG-44

## What

Validate the current description.

## Why

Metadata can be edited between CI attempts.

## Evidence

UI changes: No

\`\`\`text
Metadata tests passed.
\`\`\`

## Agent

- Agent: Test fixture
- Session/thread ID: fixture-run-1

## Acceptance checklist

- [x] Prove reruns use current metadata.
`;
const staleBody = "An earlier draft without the required sections.";
let dir;
let commit;
let pr;

before(() => {
  dir = mkdtempSync(join(tmpdir(), "verify-pr-metadata-"));
  const git = (...args) => execFileSync(
    "git",
    ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args],
    { cwd: dir, encoding: "utf8" },
  ).trim();
  git("init", "-q");
  const tree = git("write-tree");
  const base = git("commit-tree", tree, "-m", "Base commit");
  const head = git("commit-tree", tree, "-p", base, "-m", "Candidate commit");
  commit = git("commit-tree", tree, "-p", base, "-p", head, "-m", "GitHub test merge");
  git("update-ref", "HEAD", commit);
  // actions/checkout defaults to a shallow checkout of the test merge.
  writeFileSync(join(dir, ".git", "shallow"), `${commit}\n`);

  pr = {
    id: 5425421860,
    number: 36,
    title: "ci: FORG-44 validate current metadata",
    body,
    base: { sha: base, repo },
    head: { sha: head, repo: { id: 27, full_name: "contributor/repo-gates" } },
  };

  writeFileSync(join(dir, "mock-api.mjs"), `
import assert from "node:assert/strict";
globalThis.fetch = async (url, options) => {
  assert.equal(String(url), "https://api.github.com/repos/FantasticDevHQ/repo-gates/pulls/36");
  assert.equal(options.headers.Authorization, "Bearer fixture-token");
  assert.equal(options.redirect, "error");
  if (process.env.FIXTURE_API_MODE === "offline") throw new Error("fixture-token");
  if (process.env.FIXTURE_API_MODE === "http-error") return new Response("fixture-token", { status: 503 });
  if (process.env.FIXTURE_API_MODE === "invalid-json") return new Response("fixture-token");
  return new Response(process.env.FIXTURE_PR_RESPONSE);
};
`);
});

after(() => rmSync(dir, { recursive: true, force: true }));

function run({ current = pr, saved = { ...pr, body: staleBody }, apiMode = "", env = {} } = {}) {
  const eventPath = join(dir, "event.json");
  writeFileSync(eventPath, JSON.stringify({ number: 36, repository: repo, pull_request: saved }));
  const result = spawnSync(process.execPath, ["--import", "./mock-api.mjs", script], {
    cwd: dir,
    env: {
      ...process.env,
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_REPOSITORY: repo.full_name,
      GITHUB_REPOSITORY_ID: String(repo.id),
      GITHUB_REF: "refs/pull/36/merge",
      GITHUB_SHA: commit,
      GITHUB_TOKEN: "fixture-token",
      // The URL must come from the trusted repository and PR number.
      GITHUB_API_URL: "https://example.invalid",
      FIXTURE_PR_RESPONSE: JSON.stringify(current),
      FIXTURE_API_MODE: apiMode,
      ...env,
    },
    encoding: "utf8",
  });
  assert.ifError(result.error);
  assert.doesNotMatch(result.stdout + result.stderr, /fixture-token/);
  return result;
}

function rejects(options, reason) {
  const result = run({ saved: pr, ...options });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, reason);
}

test("accepts current API metadata even when the saved event body lacks the required sections", () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Validated current PR #36/);
});

test("rejects current API metadata that violates the standard even when the saved event passes", () => {
  rejects(
    { current: { ...pr, body: body.replace("## Agent", "## Other") } },
    /Include exactly one `## Agent`/,
  );
  rejects({ current: { ...pr, title: "invalid title" } }, /Use `type\(scope\)/);
  rejects({ current: { ...pr, body: body.replace("Fixes FORG-44", "Fixes FORG-45") } }, /missing FORG-44/);
});

test("rejects a head that moved since the event", () => {
  rejects({ current: { ...pr, head: { ...pr.head, sha: "a".repeat(40) } } }, /head changed/);
});

test("rejects an event head outside the checkout and a checkout outside the workflow SHA", () => {
  const wrongHead = { ...pr, head: { ...pr.head, sha: pr.base.sha } };
  rejects({ saved: wrongHead, current: wrongHead }, /checkout does not match/);
  rejects({ env: { GITHUB_SHA: "e".repeat(40) } }, /checkout does not match/);
});

test("rejects a different PR or repository", () => {
  rejects({ current: { ...pr, id: pr.id + 1 } }, /does not match the event/);
  rejects({ current: { ...pr, number: 37 } }, /does not match the event/);
  rejects(
    { current: { ...pr, base: { ...pr.base, repo: { ...repo, id: repo.id + 1 } } } },
    /does not match the event/,
  );
  rejects({ current: { ...pr, head: { ...pr.head, repo } } }, /does not match the event/);
});

test("rejects malformed or unavailable API data without using the saved event body", () => {
  rejects({ current: { ...pr, body: [] } }, /malformed PR metadata/);
  rejects({ apiMode: "invalid-json" }, /malformed PR metadata/);
  rejects({ apiMode: "offline" }, /Unable to fetch current PR metadata/);
  rejects({ apiMode: "http-error" }, /Unable to fetch current PR metadata.*503/);
});

test("rejects missing PR events or credentials", () => {
  rejects({ saved: null }, /Invalid pull_request event/);
  rejects({ env: { GITHUB_TOKEN: "" } }, /GitHub Actions token is required/);
});

test("accepts the automated release title and No ticket declaration", () => {
  const current = {
    ...pr,
    title: "chore(main): release 0.4.2",
    body: body.replace("Fixes FORG-44", "No ticket: automated release"),
    head: { ...pr.head, repo },
  };
  const result = run({ current, saved: { ...current, body: staleBody } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Validated current PR #36/);
});
