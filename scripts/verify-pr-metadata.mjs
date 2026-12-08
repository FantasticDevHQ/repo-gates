import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { validatePullRequest } from "./pr-standard.mjs";

const isId = (value) => Number.isSafeInteger(value) && value > 0;
const isSha = (value) => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);

async function fetchPullRequest(repository, number, token) {
  let response;
  try {
    response = await fetch(`https://api.github.com/repos/${repository}/pulls/${number}`, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("Unable to fetch current PR metadata from GitHub.");
  }
  if (!response.ok) {
    throw new Error(`Unable to fetch current PR metadata from GitHub (HTTP ${response.status}).`);
  }
  try {
    return await response.json();
  } catch {
    throw new Error("GitHub returned malformed PR metadata.");
  }
}

function verifyCheckout(mergeSha, headSha) {
  const git = (...args) => execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  let checkout;
  let parents;
  try {
    checkout = git("rev-parse", "HEAD").trim();
    // Read the commit headers directly. Git's history commands hide the
    // parents of a depth-one checkout, but the merge object still has them.
    const [headers] = git("cat-file", "commit", "HEAD").split("\n\n", 1);
    parents = headers.split("\n").filter((line) => line.startsWith("parent "));
  } catch {
    throw new Error("Unable to read the CI checkout commit.");
  }
  if (checkout !== mergeSha || parents.length !== 2 || parents[1] !== `parent ${headSha}`) {
    throw new Error("The CI checkout does not match the pull_request event merge and head SHAs.");
  }
}

async function main() {
  const {
    GITHUB_REPOSITORY: repository,
    GITHUB_REPOSITORY_ID: repoId,
    GITHUB_SHA: mergeSha,
  } = process.env;
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error("A GitHub Actions token is required to read current PR metadata.");

  let event;
  try {
    event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  } catch {
    throw new Error("Unable to read the pull_request event.");
  }
  const saved = event?.pull_request;
  const number = event?.number;
  const baseRepo = event?.repository;
  if (
    process.env.GITHUB_EVENT_NAME !== "pull_request" ||
    !/^[a-z0-9-]+\/(?!\.{1,2}$)[a-z0-9_.-]+$/i.test(repository ?? "") ||
    !isId(baseRepo?.id) ||
    String(baseRepo.id) !== repoId ||
    baseRepo.full_name !== repository ||
    !isId(number) ||
    !isId(saved?.id) ||
    saved.number !== number ||
    process.env.GITHUB_REF !== `refs/pull/${number}/merge` ||
    saved.base?.repo?.id !== baseRepo.id ||
    !isId(saved.head?.repo?.id) ||
    !isSha(saved.head.sha) ||
    !isSha(mergeSha)
  ) {
    throw new Error("Invalid pull_request event or GitHub Actions context.");
  }
  verifyCheckout(mergeSha, saved.head.sha);

  const current = await fetchPullRequest(repository, number, token);
  if (
    !isId(current?.id) ||
    !isId(current.number) ||
    !isId(current.base?.repo?.id) ||
    typeof current.base.repo.full_name !== "string" ||
    !isId(current.head?.repo?.id) ||
    !isSha(current.head.sha) ||
    typeof current.title !== "string" ||
    typeof current.body !== "string"
  ) {
    throw new Error("GitHub returned malformed PR metadata.");
  }
  if (
    current.id !== saved.id ||
    current.number !== number ||
    current.base.repo.id !== baseRepo.id ||
    current.base.repo.full_name !== repository ||
    current.head.repo.id !== saved.head.repo.id
  ) {
    throw new Error("Current GitHub PR or repository identity does not match the event.");
  }
  if (current.head.sha !== saved.head.sha) {
    throw new Error("The PR head changed since this CI run was queued. Validate the new head in its own run.");
  }

  const errors = validatePullRequest(current);
  if (errors.length) throw new Error(`Current PR metadata must meet the standard:\n${errors.join("\n")}`);
  console.log(`Validated current PR #${number} metadata for head ${current.head.sha}.`);
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
