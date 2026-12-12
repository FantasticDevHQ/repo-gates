// FORG-193: the two pull_request_target workflows that the Actions policies
// admit (FORG-195) must keep running trusted code only, and the protected-default-branch
// enforcer must keep this repository's acceptance-checklist rule.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { enforcePullRequestStandard } from "./enforce-pr-standard.mjs";

const directory = new URL("../.github/workflows/", import.meta.url);
const workflows = Object.fromEntries(
  readdirSync(directory)
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => [name, readFileSync(new URL(name, directory), "utf8")]),
);

const TRUSTED = {
  "pr-standard.yml": {
    checkout: /ref: refs\/heads\/\$\{\{ github\.event\.repository\.default_branch \}\}\n/g,
    command: "node scripts/enforce-pr-standard.mjs",
    writes: ["issues", "pull-requests", "statuses"],
  },
  "pr-standard-rerun.yml": {
    checkout: /repository: FantasticDevHQ\/\.github\n\s+ref: main\n/g,
    command: "node standard/scripts/rerun-org-pr-standard.mjs",
    writes: ["actions"],
  },
};

function violations(name, source) {
  const yaml = source.replace(/^\s*#.*$/gm, "");
  if (!/\bpull_request_target\b/.test(yaml)) return [];
  const trusted = TRUSTED[name];
  if (!trusted) return ["unexpected pull_request_target workflow"];
  const found = [];
  const checkouts = yaml.match(/uses: actions\/checkout@/g)?.length ?? 0;
  if (checkouts !== (yaml.match(trusted.checkout)?.length ?? 0))
    found.push("checks out untrusted code");
  if (/pull_request\.head|github\.head_ref|refs\/pull\//.test(yaml))
    found.push("refers to the pull request head");
  for (const [, command] of yaml.matchAll(/\brun: ([^\n]+)/g))
    if (command !== trusted.command) found.push(`runs ${command}`);
  for (const [, scope] of yaml.matchAll(/^\s+([\w-]+): write$/gm))
    if (!trusted.writes.includes(scope)) found.push(`grants ${scope}: write`);
  for (const [, runner] of yaml.matchAll(/runs-on: (\S+)/g))
    if (!runner.startsWith("ubicloud-")) found.push(`runs on ${runner}`);
  return found;
}

test("both pull_request_target workflows run trusted code only", () => {
  for (const name of Object.keys(TRUSTED))
    assert.match(workflows[name], /^ {2}pull_request_target:$/m, name);
  for (const [name, source] of Object.entries(workflows))
    assert.deepEqual(violations(name, source), [], name);
});

test("the contract rejects unsafe pull_request_target changes", () => {
  const base = workflows["pr-standard.yml"];
  const rerun = workflows["pr-standard-rerun.yml"];
  const cases = [
    ["another workflow", "extra.yml", base, /unexpected/],
    ["head checkout", "pr-standard.yml", base.replace("refs/heads/${{ github.event.repository.default_branch }}", "${{ github.event.pull_request.head.sha }}"), /head/],
    ["PR-selected base checkout", "pr-standard.yml", base.replace("refs/heads/${{ github.event.repository.default_branch }}", "${{ github.event.pull_request.base.sha || github.sha }}"), /untrusted/],
    ["implicit checkout", "pr-standard.yml", base.replace(/ref: refs\/heads\/.*\n/, ""), /untrusted/],
    ["default checkout", "pr-standard-rerun.yml", rerun.replace("repository: FantasticDevHQ/.github", "fetch-depth: 1"), /untrusted/],
    ["extra command", "pr-standard.yml", base.replace("node scripts/enforce-pr-standard.mjs", "pnpm install"), /runs pnpm/],
    ["write contents", "pr-standard.yml", base.replace("contents: read", "contents: write"), /contents: write/],
    ["hosted runner", "pr-standard-rerun.yml", rerun.replace(/runs-on: \S+/, "runs-on: ubuntu-latest"), /ubuntu-latest/],
  ];
  for (const [label, name, source, expected] of cases)
    assert.match(violations(name, source).join("\n"), expected, label);
});

const body = `## Summary
Require PR context.
Refs JIF-65
## What
Validate metadata.
## Why
Reduce incomplete reviews.
## Evidence
UI changes: No
\`\`\`text
6 tests passed
\`\`\`
## Agent
- Agent: Codex
- Session/thread ID: session-123
`;

test("the enforcer requires a checklist to be present, not ticked", async () => {
  const run = async (text) => {
    const statuses = [];
    const passed = await enforcePullRequestStandard({
      number: 65,
      runUrl: "https://github.com/run",
      api: async (method, path, data) => {
        if (path === "/pulls/65")
          return { title: "ci: JIF-65 enforce", body: text, state: "open", head: { sha: "abc" } };
        if (path.startsWith("/statuses/")) statuses.push(data.state);
        return method === "GET" ? [] : {};
      },
    });
    return [passed, statuses.at(-1)];
  };
  assert.deepEqual(await run(body), [false, "failure"]);
  assert.deepEqual(await run(`${body}## Acceptance checklist\n- [ ] Not done.`), [true, "success"]);
});
