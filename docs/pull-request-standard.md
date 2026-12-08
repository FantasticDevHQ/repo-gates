# Pull request standard

Synced from FantasticDevHQ/oss-standards. The validator and its regression tests
keep the canonical layout; the shared PR template comes from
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

The organization-required `Org PR standard` check validates the title, sections,
changed files and commits. It runs the validator from FantasticDevHQ/.github with
a read-only token and lists every problem in its job summary. It does not replace
code review or CI. Metadata bodies accept LF, CRLF and lone CR line endings. Run
`pnpm run test:standard` to test this repository's validator.

## CI and status checks

Full tests execute separately with read-only permissions, and CI validates the actual PR metadata with `scripts/verify-pr-metadata.mjs`.

### Retired repository `PR standard` workflow

This repository no longer has its own `PR standard` workflow, `PR standard` commit
status or bot comment (FORG-193). It duplicated `Org PR standard`, which the
organization [forbids](https://github.com/FantasticDevHQ/.github/blob/main/docs/enforcement.md),
and it had stopped running: GitHub's
[default policy for `pull_request_target`](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target#default-policy-for-pull_request_target)
blocks that event on public repositories. A blocked run shows `startup_failure`
with no jobs or logs; the reason appears only as an annotation on the run's web
page.

`Org PR standard` and `build` remain the required checks. Some behavior existed
only in the retired workflow and has no replacement:

- The acceptance-checklist rule is local to this repository. CI `build` still
  enforces it, but runs the pull request's own copy of the validator, not the
  base branch's, so reviewers must check changes to the validator.
- The bot comment and `PR standard` status are gone; read the `Org PR standard`
  job summary instead.
- The manual PR-number dispatch is gone. To check an existing PR against the
  organization rules, run `node scripts/pr-preflight.mjs --repo <this checkout>
  --pr <number>` from a FantasticDevHQ/.github checkout.

### `PR standard re-run`

GitHub does not run ruleset-required workflows when only a title or description
changes. `.github/workflows/pr-standard-rerun.yml` re-runs `Org PR standard` for
that case, but it also uses `pull_request_target`, so the same default policy
blocks it. Until an owner approves an Actions policy that allows it (FORG-195),
re-run `Org PR standard` from the PR's Checks tab after editing the metadata, or
push a commit.
