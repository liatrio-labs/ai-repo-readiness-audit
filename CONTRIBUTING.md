# Contributing

Thanks for helping improve AI Repo Readiness. Bug reports, wrong verdicts on real repos, new checks and doc fixes are all welcome.

Report security issues privately as described in [SECURITY.md](./SECURITY.md), not in a public issue.

## Table of contents

- [Ways to contribute](#ways-to-contribute)
- [Development workflow](#development-workflow)
- [Conventional commits](#conventional-commits)
- [Branch naming](#branch-naming)
- [Pre-commit hook](#pre-commit-hook)
- [Testing guidelines](#testing-guidelines)
- [Code guidelines](#code-guidelines)
- [Issues and pull requests](#issues-and-pull-requests)
- [Automated issue triage](#automated-issue-triage)
- [Questions](#questions)

## Ways to contribute

- **A wrong verdict.** Open a bug with the check's name as the report shows it, what the audit said, what it should have said, and a public repo or a minimal file layout that shows it. Wrong verdicts on real repos are the most useful reports we get.
- **A new check or a change to one.** Open a feature request first so we can agree on the rule and every outcome it can give (Pass, Partial, Fail, N/A) before you write code.
- **Docs.** Small fixes can go straight to a pull request.

## Development workflow

### Setup

Use Node.js 22 (see `.nvmrc`). Fork the repo, clone your fork, then install dev dependencies once:

```sh
script/setup
```

This runs `npm ci`, which installs `markdownlint-cli2`, Prettier, ESLint, and knip and points git at the repo's pre-commit hook (via `core.hooksPath`). The scripts themselves have no runtime dependencies. Optional: install [Task](https://taskfile.dev) for `task format`, `task format:check`, `task lint:md`, `task lint`, `task test`, `task complexity`, `task duplication`, and `task coverage`.

### Making changes

1. Create a branch from `main` (see [Branch naming](#branch-naming)).
2. Make the change, with tests. A change to a check should cover every outcome it can give.
3. Run `npm run lint` and `npm test` (or `task lint:md`, `task lint`, and `task test`). The pre-commit hook formats staged JS/JSON and runs the matching checks for the files you stage.
4. Update the docs if behavior changed: `README.md`, `docs/DEVELOPMENT.md`, or the skill's `references/`.

### Pull request process

1. Open a pull request against `main` and fill in the template.
2. Give it a [conventional commit](#conventional-commits) title. Pull requests are squash-merged, so the title becomes the commit on `main` and sets the next release's version.
3. CI must pass: **Markdownlint**, **ESLint and knip**, **Validate Agent Skill** and **Script tests**.
4. Answer review comments, from people and from the review bots, and resolve each thread once it's handled.

[AGENTS.md](./AGENTS.md) has the repo's conventions and coding standards. It's written for coding agents, and it's a quick read for people too.

## Conventional commits

Pull request titles, and ideally commit messages, follow [Conventional Commits](https://www.conventionalcommits.org/). Every merge to `main` publishes a release, and the release workflow reads the merged title to pick the version bump.

### Format

```text
<type>[optional scope]: <description>
```

### Types

| Type | Use it for | Version bump |
| --- | --- | --- |
| `feat` | a new check, flag or report feature | minor |
| `fix` | a wrong verdict or a bug | patch |
| `docs` | documentation only | patch |
| `refactor` | a code change that neither fixes a bug nor adds a feature | patch |
| `perf` | a performance improvement | patch |
| `test` | adding or updating tests | patch |
| `build` / `ci` | build, dependencies or workflows | patch |
| `chore` | anything else | patch |
| `revert` | reverting an earlier change | patch |

Any type with `!` (`feat!: …`), or a `BREAKING CHANGE:` footer, is a major bump.

### Scope

A scope says which part changed. Common ones here are the skill or script name:

- `feat(ai-repo-readiness-audit): add a check for agent sandboxing`
- `fix(report): escape repo names in the HTML report`
- `docs(readme): clarify the install steps`

### Examples

```sh
git commit -m "feat(ai-repo-readiness-audit): score coverage floors in monorepos"
git commit -m "fix(audit): don't count vendored lockfiles"
git commit -m "feat!: rename the audit JSON's checks key" -m "BREAKING CHANGE: readers of ai-native-audit.json must use the new key"
```

## Branch naming

```text
<type>/<short-description>
```

Use the commit types as prefixes, in lowercase kebab-case, for example `feat/coverage-floors`, `fix/vendored-lockfiles` or `chore/update-markdownlint`.

## Pre-commit hook

`script/setup` (or `npm install`) turns on `.githooks/pre-commit`. It formats staged JS/JSON with Prettier, lints staged markdown against `.markdownlint-cli2.jsonc` (the same config CI uses), and runs `npm test` when you stage scripts, tests or `package.json`. To run it by hand:

```sh
.githooks/pre-commit
```

`git commit --no-verify` skips it, but CI runs the same checks.

## Testing guidelines

- Tests use `node:test` and live in `tests/scripts/`. They build fixture repos in the OS temp dir, so they never touch your checkout.
- A new or changed check needs a test for each outcome it can give: Pass, Partial, Fail and N/A.
- Tests must be deterministic and must not reach the network. The `--online` tests use fake CLIs on `PATH`.
- The HTML report has a golden snapshot. When a change is meant to change the HTML, review the diff and run `UPDATE_SNAPSHOTS=1 npm test`.

[docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md) has the commands for running each script by hand.

## Code guidelines

- Scripts are Node.js 22 ES modules (`.mjs`) with no runtime dependencies. Keep it that way, so the skills run anywhere Node does.
- Audited repos are untrusted. Never build a shell string from their data: run commands with `execFileSync(cmd, [args])`, and put repo-derived paths after `--`. `tests/scripts/shell-safety.test.mjs` enforces this.
- The script decides what files can settle; the skill's model judges the rest. A check's rule lives in `ai-repo-readiness-audit/references/`, and its scoring in `ai-repo-readiness-audit/scripts/`.
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) explains how the pieces fit together.

## Issues and pull requests

- Open bugs and features with the GitHub issue forms under **New issue** (they ask for acceptance criteria or expected behavior).
- Pull requests use [`.github/pull_request_template.md`](./.github/pull_request_template.md). Required sections: **Linked issue**, **Why**, **Summary**, **Testing**, **Risk and rollback**, plus the checklist.

### Write the PR for the diff

Match the body to the blast radius. Reviewers should not re-read the same fact in Why, Summary, and Testing.

- **Linked issue:** use `Fixes #n` so merge closes the issue. If there isn't one, write `n/a — …` (don't leave a bare `Fixes #`).
- **Tiny docs or chore PRs:** a few sentences per section is enough. Skip file-by-file changelogs and acceptance-criteria inventories when the diff is self-explanatory.
- **Larger or check-logic PRs:** expand Testing (each outcome you covered) and Risk; put non-obvious follow-ups in Summary.
- Prefer `n/a — …` over padding empty sections.

#### Write for a reviewer, not a second design doc

The PR body orients a human in about 30 seconds. The Files tab carries the detail. Prefer value and judgment calls over a guided tour of the diff.

- **Why:** the problem and why this change is worth merging. Lead with usefulness / risk reduced — not implementation.
- **Summary:** what landed and what's in/out of scope. Don't narrate file paths line-by-line, paste line numbers, or restate what the diff already shows. Point at a path or section name only when the reviewer would otherwise miss a non-obvious place to look.
- **Net-new tools or dependencies:** if the PR introduces something the team may not know (a library, CLI, eval harness, service), strike that first in Summary: name it, link its docs or homepage, one sentence for what it is, and one for how we use it here (runtime vs dev-only, required vs opt-in). Don't make the reviewer open a search tab to start the review.
- **Testing:** commands run and what they showed. Don't re-explain the design.
- **Risk and rollback:** blast radius and how to undo.

Don't force a second tab for orientation. If a sentence only helps someone who already has a file open at a specific line, put a review comment on that line in Files, or put it in durable docs — not in the PR body.

**Too long** for a one-file docs tweak (restates the same story four ways, plus unused sections):

```markdown
## Linked issue
None. Raised directly: the repo fails its own agents-md-under-100-lines check.

## Why
Before: AGENTS.md ended with @docs/… After: plain paths… (long before/after)

## Summary
Replaces the @ imports…

## Acceptance criteria
- [x] agents-md-under-100-lines passes…
- [x] No other check regresses…

## Changes
- AGENTS.md: Long-form docs section…

## Testing
(full before/after table of every check)

## Notes for reviewers
No setup needed…
```

**Right-sized** for the same change:

```markdown
## Linked issue

n/a — no issue; raised directly from the failing self-audit check.

## Why

AGENTS.md `@`-imports long docs, so Claude expands them every session and
fails `agents-md-under-100-lines`.

## Summary

Replace the three `@` imports with plain paths and when-to-read guidance.
Use `./CONTRIBUTING.md` so the reference detector still counts it.

## Testing

`deterministic-report.mjs`: `agents-md-under-100-lines` Fail→Pass (58 lines).
`npm run lint` and `npm test` pass.

## Risk and rollback

Docs no longer auto-load into agent context. Revert this commit to roll back.
```

**Too long** for a PR that adds a net-new tool (line-number tour, assumes the tool is known, restates format rules three times):

```markdown
## Why
npm test covers scripts but not model judgment…

## Summary
What's being tested (the prompt text the model gets):
1. The check's rubric: references/checks.md, lines 125–129…
2. How to score: SKILL.md Step 3 from line 133 through Step 4
   lines 156–175. Line 171 holds the format rules…

Changes:
- Adds promptfoo evals in evals/…
- Grades each answer as judgment and format…
- A custom provider calls Claude through @anthropic-ai/sdk…
(and so on — implementation walkthrough before value)
```

**Right-sized** for the same kind of change:

```markdown
## Why

`npm test` covers what the scripts decide. Nothing covers what the model
decides when it scores judgment checks. A rubric change can alter audit
results with no test noticing.

## Summary

Introduces [Promptfoo](https://www.promptfoo.dev/) — an open-source
framework for evaluating LLM prompts with fixtures and assertions (think:
test runner, but for model outputs). New to this repo; used only as a
dev-time harness under `evals/`, not during a normal audit.

- First check covered: `skills-cover-org-knowledge` (7 cases).
- Grades **judgment** (status/citation) and **format** (write-step rules).
- Not wired into CI yet. Run with `npm run eval`.

## Testing

`npm run eval:repeat`: judgment 21/21, format 20/21.
`npm test` and lint pass.

## Risk and rollback

No skill behavior change. Paid API only on `npm run eval`. Revert undoes it.
```

## Automated issue triage

This section is for maintainers, and for anyone running the workflow on a fork.

Triage is **opt-in**. Issue templates may apply **`bug`** or **`enhancement`** for
classification; those labels alone do **not** start the workflow. A maintainer (or anyone
with label permission) must add **`needs-triage`** to run the
[Issue Triage workflow](.github/workflows/issue-triage.yml):

1. **Rubric selection** — the workflow picks a quality rubric based on the issue labels:
   `bug` → `.github/issue-quality/bug.md`; `enhancement` → `feature.md`;
   neither → `generic.md`; both `bug + enhancement` → `bug.md`.
2. **Claude review** — Claude evaluates the issue against the rubric and posts (or updates)
   a single sticky comment marked with `<!-- triage-bot -->`.
3. **Triage labels** — a successful run removes `needs-triage` and sets exactly one
   mutually exclusive outcome label:
   - `triage:ready` — enough detail to pick up.
   - `triage:needs-info` — one or more gaps; the comment lists concrete asks.
   If the workflow fails before apply, `needs-triage` stays so a later eligible event can
   retry.

**Re-triage on edits:** if an issue is edited while `triage:needs-info` is set, the
workflow re-runs and updates the same comment. Edits are throttled to once per 60 seconds
to avoid burst noise. To force another pass after `triage:ready`, remove that label and
add `needs-triage` again.

**Humans are never blocked.** Anyone on the team can pick up or advance an issue regardless
of its triage label — the labels are signals for automation and board filtering, not gates.

### Required labels

The following labels must exist in the repository (created via `gh label create` or the
GitHub UI). If you are setting up a fork, run:

```sh
gh label create "triage:needs-info" --description "Issue needs more information before it can be acted on" --color "e4e669"
gh label create "triage:ready"      --description "Issue has enough detail to be picked up" --color "0e8a16"
gh label create "needs-triage"      --description "Issue needs initial triage review" --color "fbca04"
```

### Anthropic auth (Workload Identity Federation)

The triage workflow authenticates to Claude via **OIDC / Workload Identity Federation** — no
`ANTHROPIC_API_KEY` secret. See
[GitHub Actions WIF](https://platform.claude.com/docs/en/manage-claude/wif-providers/github-actions).

**One-time in the Claude Console** (org admin): Settings → Workload identity → Connect workload →
GitHub Actions. Create a federation rule whose subject matches this repo’s Actions runs, for
example subject prefix `repo:liatrio-labs/ai-repo-readiness-audit:` (issue workflow runs are not tied to a
branch ref — do not pin the rule to the default branch only).

**Actions variables** (repo or org — these are IDs, not credentials):

| Variable | Required | Example |
| --- | --- | --- |
| `ANTHROPIC_FEDERATION_RULE_ID` | yes | `fdrl_…` |
| `ANTHROPIC_ORGANIZATION_ID` | yes | Anthropic org UUID |
| `ANTHROPIC_SERVICE_ACCOUNT_ID` | usually | `svac_…` |
| `ANTHROPIC_WORKSPACE_ID` | if rule spans workspaces | `wrkspc_…` |

Also ensure the [Claude GitHub App](https://github.com/apps/claude) can access this repository.

## Questions

Open an issue with your question. For anything about a security problem, use [private vulnerability reporting](./SECURITY.md) instead.
