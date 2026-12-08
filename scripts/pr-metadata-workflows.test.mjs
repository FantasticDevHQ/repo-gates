// Contract for FORG-193: Org PR standard is the only PR metadata check, and the
// only `pull_request_target` workflow is the re-run helper, which runs trusted
// organization code and never pull request code.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../", import.meta.url);
const directory = new URL(".github/workflows/", root);
const RERUN = "pr-standard-rerun.yml";
const workflows = Object.fromEntries(
  readdirSync(directory)
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => [name, readFileSync(new URL(name, directory), "utf8")]),
);

function violations(name, source) {
  const yaml = source.replace(/^\s*#.*$/gm, "");
  if (!/\bpull_request_target\b/.test(yaml)) return [];
  const found = [];
  if (name !== RERUN) found.push("unexpected pull_request_target workflow");
  const checkouts = yaml.match(/uses: actions\/checkout@/g)?.length ?? 0;
  const trusted =
    yaml.match(/repository: FantasticDevHQ\/\.github\n\s+ref: main\n/g)?.length ?? 0;
  if (checkouts !== trusted) found.push("checks out something other than the organization code");
  if (/pull_request\.head|github\.head_ref|refs\/pull\//.test(yaml))
    found.push("refers to the pull request head");
  for (const [, command] of yaml.matchAll(/\brun: ([^\n]+)/g))
    if (!/^node standard\/scripts\/[\w-]+\.mjs$/.test(command))
      found.push(`runs ${command}`);
  for (const [, scope] of yaml.matchAll(/^\s+([\w-]+): write$/gm))
    if (scope !== "actions") found.push(`grants ${scope}: write`);
  for (const [, runner] of yaml.matchAll(/runs-on: (\S+)/g))
    if (!runner.startsWith("ubicloud-")) found.push(`runs on ${runner}`);
  return found;
}

test("the retired repository PR standard workflow and enforcer stay removed", () => {
  for (const path of [".github/workflows/pr-standard.yml", "scripts/enforce-pr-standard.mjs"])
    assert.equal(existsSync(new URL(path, root)), false, path);
});

test("every pull_request_target workflow meets the trusted-code contract", () => {
  assert.match(workflows[RERUN], /^ {2}pull_request_target:$/m);
  for (const [name, source] of Object.entries(workflows))
    assert.deepEqual(violations(name, source), [], name);
});

test("the contract rejects unsafe pull_request_target changes", () => {
  const safe = workflows[RERUN];
  const cases = [
    ["another workflow", "extra.yml", safe, /unexpected/],
    ["PR head checkout", RERUN, safe.replace("ref: main", "ref: ${{ github.event.pull_request.head.sha }}"), /head/],
    ["default checkout", RERUN, safe.replace("repository: FantasticDevHQ/.github", "fetch-depth: 1"), /checks out/],
    ["repository script", RERUN, safe.replace("node standard/scripts/", "node scripts/"), /runs node scripts/],
    ["write contents", RERUN, safe.replace("contents: read", "contents: write"), /contents: write/],
    ["hosted runner", RERUN, safe.replace(/runs-on: \S+/, "runs-on: ubuntu-latest"), /ubuntu-latest/],
  ];
  for (const [label, name, source, expected] of cases)
    assert.match(violations(name, source).join("\n"), expected, label);
});
