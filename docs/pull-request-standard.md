# Pull request standard

Synced from FantasticDevHQ/oss-standards. The workflow, validator, enforcer and
regression tests keep the canonical layout; the shared PR template comes from
[FantasticDevHQ/.github](https://github.com/FantasticDevHQ/.github/blob/main/.github/pull_request_template.md).
Local changes add the acceptance-checklist requirement and the read-only CI
validation of actual PR metadata.

The pull request Summary is the source of ticket linkage. Use the owning
ticket in the title for tracked work so it stays visible in squash history.

## Titles

Every pull request, including bot and dependency PRs, uses a Conventional Commit
title:

```text
type(scope): short description
```

Use a lowercase type: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`,
`test`, `build`, `ci`, `chore`, or `revert`. The scope is optional. For a
breaking change, put `!` before the colon. A single-ticket PR may put the
uppercase ticket ID first in the description, and must then declare it in
Summary. Examples:

```text
fix(auth): correct session expiry
fix(auth): JIF-65 correct session expiry
feat(api)!: require authenticated requests
```

## Commits

Commits inherit the pull request's ticket linkage. Use the repository's
commit-message convention. A commit may carry a matching subject suffix such as
`(JIF-65)` or an explicit body reference such as `Refs JIF-65`. Declare any
additional Linear ticket explicitly named by either convention in Summary.

Use the PR title and description for the default squash message so trunk history
preserves both the owning ticket and its linkage declaration.

Outside contributors follow the shared
[contributing guide](https://github.com/FantasticDevHQ/.github/blob/main/CONTRIBUTING.md);
keep its Commits and Pull requests sections consistent with this standard.

Use the organization PR template and fill in these level-two headings exactly once, in order:

| Section  | Required content                                                       |
| -------- | ---------------------------------------------------------------------- |
| Summary  | Resulting behavior and a link to the ticket named in the title.        |
| What     | Concrete changes and scope.                                            |
| Why      | The problem, its impact, and the reason for this approach.             |
| Evidence | Actual verification, results, what they prove, and limitations.        |
| Agent    | Agent name, actual session/thread ID, and session link when available. |

Keep the acceptance checklist after Agent; this repository's validator requires
an `## Acceptance checklist` with at least one checkbox item after the Agent section. HTML comments, empty sections, and
placeholders such as `TBD`, `N/A`, and `Pending` do not satisfy the standard.

## Linear linkage

In Summary, declare every ticket the PR works on, on standalone lines outside
comments and code. The validator requires a declaration for every ticket that
any commit references, and for the title ticket when there is one. Several IDs
may follow one word:

```text
Fixes JIF-65, JIF-66
Refs JIF-70
```

| Declaration          | Use                                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------- |
| `Fixes JIF-123`      | The ticket is completed. Linear applies its configured merged status.                     |
| `Refs JIF-123`       | Partial work. Other workflow automation can run, but merge does not apply merged status.  |
| `Relates to JIF-123` | An informational relation with no status automation.                                      |

A raw full Linear issue URL may replace an ID. A GitHub issue reference
(`Fixes #42`, `Refs owner/repo#42` or a full issue URL) satisfies the Summary
declaration for outside contributors; it never substitutes for a Linear ticket
that a commit or the title references. Every target on a declaration line must
be a valid ticket or issue. The validator also accepts
Linear's other documented closing, non-closing, and relation words, such as
`Closes`, `Implements`, `References`, `Part of`, and `Related to`. A PR that works
on no ticket or issue states `No ticket: <reason>` in Summary instead. A feature PR also
links its Linear project.

Linear does not re-detect tickets that were linked by earlier merges into a
feature branch when that branch merges to the default branch. The feature PR's
Summary must list them again; the validator enforces this through the commits.

An ordinary Markdown ticket link is context, not a declaration. Magic words in
PR comments do not create Linear associations. These rules follow
[Linear's GitHub integration documentation](https://linear.app/docs/github).

### One-time Linear setup per team

Native linking requires the correct Linear workspace's GitHub integration with
access to the organization and repository. In Linear, under Settings > Team >
Workflows & automations:

1. Enable **Link commits to issues with magic words**, and add the GitHub push
   webhook that Linear shows. Commit linking works with one GitHub organization.
2. Optionally add branch-specific rules for the PR target branch. For example,
   a merge into `^feat/.*` sets an "Integrated" status and a merge into `main`
   sets Done. Rules apply to target branches only.

Check these when a correctly declared PR or commit does not appear in Linear.
GitHub autolinks, Markdown links, and GitHub issue sync are separate from
Linear's native association.

Evidence must include a reviewer-accessible HTTPS link or fenced test, log, or API
output. Explain which checks passed and what the result demonstrates. A bare
"tests passed" statement, local filesystem path, or promise of future testing does
not count. Keep evidence current after material changes and remove private data.
The automated check validates structure and the presence of proof, not the truth
of a result, ticket existence, link permissions, or whether coverage is sufficient.
Reviewers assess those details.

In Evidence, explicitly declare `UI changes: Yes` or `UI changes: No`.
UI changes require screenshots and/or video of the affected flow, uploaded
through GitHub attachments or published as a GitHub Actions artifact (for
example a recording from an end-to-end job, which agents without a browser can
produce). At least one is required; both are welcome when useful.
Embed screenshots inline and label the proof fields you include:

```markdown
UI changes: Yes

- Screenshot: ![Affected flow](https://github.com/user-attachments/assets/UPLOAD_ID)
- Video: https://github.com/user-attachments/assets/RECORDING_ID
- Video: https://github.com/OWNER/REPO/actions/runs/RUN_ID/artifacts/ARTIFACT_ID
```

Upload attachments with the GitHub CLI rather than a browser: write the local
reference on the labeled line (`- Screenshot: ![Affected flow](./flow.png)`), then
run `gh pr edit <n> --body-file body.md --attach './flow.png#Affected flow'` (also
`gh pr create` and `gh pr comment`). `gh` uploads the file and rewrites the
reference to the attachment URL.

The validator inspects changed frontend files, styles, markup, and image assets,
excluding tests and fixtures. Detected UI files require visual proof even
if the declaration says No. Declare Yes for UI changes in other file types too,
such as server-rendered templates in backend code. Use GitHub upload or Actions artifact URLs.
Reviewers verify the media actually demonstrate
the affected flow; the validator checks references, not image or video contents.
Backend,
package, and CI changes can use test results, logs, or API output. Do not commit
evidence files to the repository or use them as developer documentation.

In Agent, use these fields:

```markdown
## Agent

- Agent: Codex
- Session/thread ID: actual-thread-id
- Session link: codex://threads/actual-thread-id
```

Agent and Session/thread ID are required, and placeholders fail validation.
Use the actual creating agent/session, not the session of an unrelated reviewer.
For automation, use the bot name, run ID, and workflow/run URL. For human-only
PRs, identify the author and use `human-authored` as the session/thread ID.
Include a session link when available; model/version, GitHub submitter, and a
parent/delegating thread ID are useful optional fields. Record only known values.

The `PR standard` workflow reads current PR metadata on opening, editing,
reopening, pushes, and readiness for review. Invalid PRs receive a failing
`PR standard` commit status and one bot comment listing corrections. Later runs
update that comment; correcting the metadata changes it to a passing message.
PRs remain open so authors can fix them. Configure required-status protection
separately where supported. It does not replace code review or CI.

The workflow grants explicit contents-read, PR-write, issue-write, and status-write
permissions to fetch metadata/files, update feedback, and publish statuses.
It runs trusted base-branch scripts only, with no PR code execution or
dependency installation. It publishes the status on the PR head SHA explicitly,
so metadata edits can clear a failure without another commit. To revalidate a PR
or retry an API failure, re-run its existing `pull_request_target` run; do not
dispatch this workflow by hand. Run `pnpm run test:standard` to test the validator
and bot behavior.

Metadata bodies accept LF, CRLF and lone CR line endings. If the metadata API or
feedback update fails after the head is known, the enforcer attempts a failure
status and rethrows the original error even if status publication also fails.

## CI and status checks

The pull_request_target workflow checks out the trusted base SHA and never installs or executes PR-head code with its write token. Full tests execute separately with read-only permissions, and CI validates the actual PR metadata with `scripts/verify-pr-metadata.mjs`. A PR that changes the validator cannot activate it through its own automatic metadata run; the change takes effect after merge. Never dispatch the workflow from a PR or other unmerged branch: a dispatch runs that branch's code with the write token. Configure required status protection separately where supported.

## Actions policies for pull_request_target

`PR standard` and `PR standard re-run` run under two repository Actions policies,
approved by the owner and applied on 2026-12-08 (FORG-195). Each is active and
allows only `pull_request_target`:

| Policy ID | Workflow file                              |
| --------- | ------------------------------------------ |
| 26644     | `.github/workflows/pr-standard.yml`        |
| 26645     | `.github/workflows/pr-standard-rerun.yml`  |

If either file is renamed, update its policy. The policy for `pr-standard.yml`
also refuses the `workflow_dispatch` trigger that the file still declares. That
refusal is intentional.

Verified on 2026-12-08 with a description edit on PR #44 at head `de7b01b`:

- [`PR standard` run 47978091886](https://github.com/FantasticDevHQ/repo-gates/actions/runs/47978091886)
  succeeded and posted a success status on that head.
- [`PR standard re-run` 47978091981](https://github.com/FantasticDevHQ/repo-gates/actions/runs/47978091981)
  succeeded and re-ran
  [`Org PR standard` 47976945378](https://github.com/FantasticDevHQ/repo-gates/actions/runs/47976945378),
  which passed on attempt 3.
- Manual dispatch was refused from
  [`main`](https://github.com/FantasticDevHQ/repo-gates/actions/runs/47978116192)
  and from
  [one other branch](https://github.com/FantasticDevHQ/repo-gates/actions/runs/47978119357).

Limits:

- The repository's checklist rule requires an acceptance checklist to be present
  with at least one checkbox item. It does not require any box to be ticked.
- The `PR standard` status is not a required check, so a failing one does not
  block a merge. `Org PR standard` does not have the checklist rule.
- Refusal of manual dispatch is shown for those two refs only. Behavior on other
  refs, and for workflow paths the policies do not match, is not proven.
- `PR standard re-run` holds `actions: write` and runs a script from
  FantasticDevHQ/.github at its moving `main` branch, which stays trusted.

### History: blocked runs on 2026-12-07 and 2026-12-08

Before these policies, GitHub's
[default policy for `pull_request_target`](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target#default-policy-for-pull_request_target)
blocked that event on this public repository. From 2026-12-07 22:10 UTC until the
policies were applied on 2026-12-08 03:17 UTC, observed runs of both workflows
ended in `startup_failure` with no jobs or logs. The reason appeared only as an
annotation on the run's web page, for example
[run 47971695178](https://github.com/FantasticDevHQ/repo-gates/actions/runs/47971695178).
No source change could lift the block.
