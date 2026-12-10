# Development Guide

## Setup

Prerequisites:

- Node.js 22 (see `.nvmrc`; matches CI) and npm
- `git`
- Optional: Python 3.12 and `pip`, to run the **Validate Agent Skill** check locally (see [Troubleshooting](#troubleshooting)), and for `task complexity`
- Optional: [Task](https://taskfile.dev) (`go-task`), for `task format`, `task format:check`, `task lint:md`, `task lint`, `task test`, `task prompt-eval`, `task prompt-eval:repeat`, `task complexity`, `task duplication`, and `task coverage` (see [Format](#format), [Lint](#lint), [Test](#test), [Code complexity](#code-complexity), [Code duplication](#code-duplication), and [Coverage](#coverage))
- Optional: `gh`, `glab` or `az`, signed in, to try `--online`

Then:

```bash
script/setup
```

This checks the Node version, runs `npm ci` to install `markdownlint-cli2`, Prettier, ESLint, and knip, and wires the pre-commit hook via the `prepare` script. It asks nothing, so cloud agents and CI can run it too.

## Format

```bash
task format
task format:check
```

Formats (or checks) `.mjs`, `.js`, `.json`, and `.jsonc` with Prettier. Prefer the Task targets; the npm equivalents are `npm run format` and `npm run format:check`. The pre-commit hook formats staged matches automatically. Markdown stays with markdownlint (below). The tree is not fully Prettier-normalized yet — a follow-up change will run `task format` across the repo and add a CI `format:check` job; until then `task format:check` may fail on untouched files.

## Lint

```bash
npm run lint
```

Runs markdown, JavaScript, and unused-code checks:

- `npm run lint:md` — `markdownlint-cli2` on all `*.md` files (`task lint:md` with Task)
- `npm run lint:js` — ESLint (flat config in `eslint.config.mjs`) on `*.mjs` / `*.js`
- `npm run lint:knip` — knip for unused files and dependencies (`knip.jsonc`)

The pre-commit hook runs the matching linters for what you stage (markdownlint for `*.md`, ESLint for JS, knip when the script tree or `package.json` changes).

To run ESLint and knip and keep the output under `reports/lint/`:

```bash
task lint
```

Writes `reports/lint/eslint.txt` and `reports/lint/knip.txt` (gitignored). Needs [Task](https://taskfile.dev) and a completed `npm ci`. The same target is also registered as `eslint` and `knip`.

## Code complexity

```bash
task complexity
```

Runs [lizard](https://github.com/terryyin/lizard) (pinned in `Taskfile.yml`) over `ai-repo-readiness-audit/` and writes `reports/complexity/lizard.txt` plus `reports/complexity/lizard.csv`. Needs [Task](https://taskfile.dev) and Python 3 with `venv` (on Debian/Ubuntu: `python3-venv`); the first run creates a local venv under `.tools/` and installs lizard there. `reports/` and `.tools/` are gitignored.

The same target is also registered under the name `lizard`.

## Code duplication

```bash
task duplication
```

Runs [jscpd](https://github.com/kucherenko/jscpd) (pinned in `Taskfile.yml`) over `ai-repo-readiness-audit/` and writes `reports/duplication/jscpd.txt` plus `reports/duplication/jscpd-report.html`. Needs [Task](https://taskfile.dev) and `npm`; the first run installs jscpd under `.tools/`. Finding clones does not fail the task — it is report-only. `reports/` and `.tools/` are gitignored.

The same target is also registered under the name `jscpd`.

## Test

```bash
task test
```

Runs the `node:test` suites in `tests/scripts/` against fixture repos built in the OS temp dir (`npm test` without Task).

The HTML report has a golden snapshot (`tests/scripts/fixtures/render-report/audit.html`). When a change to `render-report.mjs` is meant to change the HTML, review the diff and then update the snapshot:

```bash
UPDATE_SNAPSHOTS=1 npm test
```

`docs/SUPPORTED-STACK.md` is generated from the detectors' tables (ecosystems, tool and scanner names, CI paths, host CLIs, check apps, harness folders). After changing one of those tables, rewrite it; the tests fail until you do:

```bash
node .github/scripts/supported-stack.mjs
```

## Coverage

```bash
task coverage
```

Runs the same `node:test` suites as `npm test` with Node's built-in coverage reporter and writes `reports/coverage/coverage.txt` plus `reports/coverage/lcov.info`. Needs [Task](https://taskfile.dev) and Node.js 22. `reports/` is gitignored.

## Prompt evals

`npm test` covers what the scripts decide. What the skill's model decides (judgment checks, candidate Confirm steps and the docs judge) is tested with [promptfoo](https://www.promptfoo.dev) in `evals/`. Each case gives Claude Sonnet 5.5 the same input as a real audit, built from the shipped `SKILL.md` Step 3 and the check's rubric in `references/checks.md`, and plain JavaScript grades the answer twice: **judgment** (the expected status, citing what the case names) and **format** (Step 4's rules: short evidence and remediation, no check named by ID). No model grades answers.

```bash
npm run prompt-eval                                       # each case once
npm run prompt-eval:repeat                                # each case 3 times; a case passes at 3 of 3
npm run prompt-eval:repeat -- -o evals/results/run.html   # also save a browsable report
```

With Task: `task prompt-eval` and `task prompt-eval:repeat`, which pass extra arguments after `--` the same way. Both print judgment and format counts per case and exit `1` when anything fails. Results land in `evals/results/` (gitignored).

- **Sign-in:** `ant auth login` (the Anthropic CLI), or export `ANTHROPIC_API_KEY`. Calls bill that Console organization, not a claude.ai plan.
- **Cost:** about $0.01 a call. promptfoo caches each answer by its full prompt, each repeat apart, so a re-run pays only for cases whose prompt changed.
- **Add a case:** an entry in `evals/cases/<check-id>.yaml` with `check`, `expect_status`, `expect_cite` (a regex the evidence must match) and `files`, the tiny repo inline (optional: `untracked`, and `flags` as a map like `{ monorepo: "no" }`). The real `audit.mjs` writes the facts, so a detector change that breaks a case means the prompt needs updating.

## Run the audit script (development / testing)

```bash
node ai-repo-readiness-audit/scripts/audit.mjs
```

Emits facts and verdicts JSON to stdout. Run from anywhere inside a git repo — the script locates the repo root itself via `git rev-parse`. Pass pre-flight answers with `--harnesses claude-code,cursor` and `--monorepo no` (or package globs), or any other config answer as a flag (`--ai-review yes`); add `--unattended` when no one can answer (`AI_READINESS_UNATTENDED=1` or a truthy `CI` does the same; `AI_READINESS_UNATTENDED=0` turns it off; tests clear both in `tests/scripts/helpers.mjs`), so the flags count as inferred and each answer left out makes the checks that need it N/A.

Pass `--online` to ask the host for branch protection (Checks `required-ci-checks` and `human-review`), on GitHub secret scanning (Check `secrets-scanning`), to list CI runs read-only (Check `agents-read-ci`), whether the signed-in identity can push (Check `agents-trigger-ci`), on GitHub recent CI run times (Check `fast-ci`), the hosted apps that report checks on recent commits and pull requests, such as SonarQube Cloud (Check `code-health-watched`), and the reusable workflows CI calls from other repos, through its own CLI: `gh` (GitHub, including GitHub Enterprise Cloud hosts such as `acme.ghe.com`), `glab` (GitLab) or `az` with the azure-devops extension. The CLI must be installed and either signed in or given a token in its environment (`GH_TOKEN`, `GITLAB_TOKEN`); there is no `auth status` pre-check, so the reads themselves decide. Otherwise the facts say `unverifiable` and the run continues. Without `--online` the script makes no network calls; `online.cli` says whether the host's CLI is on PATH. The tests use fake CLIs on `PATH` (`tests/scripts/online.test.mjs`) and never reach the network.

CI that calls a GitHub reusable workflow in another repo (`uses: <owner>/<repo>/.github/workflows/<file>@<ref>`) is followed like a local include when the script can read it: from a folder of local clones with `--remote-workflows <dir>` (`<dir>/<owner>/<repo>/` or `<dir>/<repo>/`), else through `gh api` with `--online`. Without either, or when a read fails, `guardrails.ci_workflows.remote_workflows.unread` lists it and the CI checks' Fail and Partial verdicts become "Incomplete:" candidates. The `uses:` value is untrusted: each part is checked against a strict pattern before it reaches a path or `gh`, and reads are bounded per run (`REMOTE_LIMITS` in `ai-repo-readiness-audit/scripts/lib/detectors/remote-workflows.mjs`). Tests: `tests/scripts/remote-workflows.test.mjs`.

The audit's clock, `generated_at`, is the current time, which date-based checks measure from. Fixture commits in `tests/scripts/helpers.mjs` default to a day before the test run. `SOURCE_DATE_EPOCH` is deliberately ignored, because build shells such as Nix set it.

In a shallow clone (`git clone --depth 1`, common in cloud agents and CI) the facts' `git_history` says so, names the checks that read history, and suggests `git fetch --depth=500`; those checks' evidence starts "Shallow clone, history cut off" and their history-dependent verdicts are candidates. Tests build one with `git clone --depth 1 file://<fixture>` (`tests/scripts/history.test.mjs`).

The output's top-level keys are pinned in `tests/scripts/fixtures/audit-cli/top-level-keys.json`. Changing them needs a `SCHEMA_VERSION` bump in `audit.mjs` and then `UPDATE_SNAPSHOTS=1 npm test`.

The script reads the optional `.ai-readiness.jsonc` at the target repo's root (or `--config <path>`). It writes it only with `--save-config`, which fills the answer flags into it (creating it from the template when missing, never changing a set value) and reports the result in `config_save`; `--no-save-config` records an opt-out, and `--unattended` saves nothing. `--init-config` prints the template; `--init-config --write` creates it unless one exists (exit `6`). A config that can't be parsed exits `5`; invalid values land in `config.warnings`. Guide: `ai-repo-readiness-audit/references/config.md`.

`--save` writes the facts to `facts.json` in a `.ai-readiness` folder at the worktree root and prints that path instead. The folder is created with a `.gitignore` of `*` (an existing one is kept), so the run leaves `git status --porcelain` clean, and the skill's model writes its changes and effort files there too: an agent can read and write it, unlike the git directory or the temp dir. No detector reads it (`trackedFiles()` and root listings in `lib/detectors/utils.mjs` leave it out); it doesn't touch `.ai-readiness.jsonc`. `--save <file>` (or `--save=<file>`, relative to the current directory) writes there instead; a flag right after `--save` is never taken as the file. Exit `7` means the file couldn't be written, or the folder is a symlink or holds committed files.

```bash
node ai-repo-readiness-audit/scripts/audit.mjs --save
node ai-repo-readiness-audit/scripts/audit.mjs --save <file> --harnesses claude-code
```

## Script-only report (no model)

```bash
node ai-repo-readiness-audit/scripts/deterministic-report.mjs --harnesses claude-code --monorepo no
```

Writes `docs/ai-native-audit.deterministic.{json,html}` from `final` verdicts only; every other check is listed as not evaluated. Takes `--config`, `--online`, `--out <file.json>`, `--include-candidates` and `--fail-on fail|partial` (exits `4`). Details: `ai-repo-readiness-audit/references/verdicts.md`.

## Docs judge input

```bash
node ai-repo-readiness-audit/scripts/docs-judge-input.mjs README.md
```

Prints the docs judge's input for one key doc (the facts list them at `wayfinding.docs_refs.docs`): the doc with line numbers, the commands and paths it names marked found or not, their current content, and the code commits since the doc last changed. It's capped at 60,000 bytes (`--max-bytes`). In a shallow clone it starts with a warning that the commit list is cut off. No model is called; the skill's model reads it with `ai-repo-readiness-audit/references/docs-judge.md`.

## Worklist and audit JSON

```bash
node ai-repo-readiness-audit/scripts/worklist.mjs facts.json
node ai-repo-readiness-audit/scripts/write-audit.mjs facts.json changes.json
```

The worklist is what the skill's model scores from. `write-audit.mjs` merges the model's changes file into the script's verdicts and writes `docs/ai-native-audit.json`; it exits `2`, writing nothing, when a check with no verdict is missing, `Override:` is misused, the narrative is empty, `model` is given but isn't a non-empty string, or `answers.ai_review` is unresolved (unless `--unattended` didn't find it and its checks are N/A). The audit's `run` block records that `model` and the scoring time.

## Render the HTML report

```bash
node ai-repo-readiness-audit/scripts/render-report.mjs docs/ai-native-audit.json docs/ai-native-audit.html
```

The HTML file is shareable and read-only when opened as a file. To mark Fail/Partial checks as doesn't-apply (required reason, written as `skip` on the sibling JSON), serve it locally:

```bash
node ai-repo-readiness-audit/scripts/serve-report.mjs docs/ai-native-audit.json
# optional: --port 8765  --no-open
```

Binds `127.0.0.1` only. Skip controls appear only after the page gets `{ "skips": true }` from `/api/capabilities`. Marking a check writes `skip` on the audit JSON **and** into the repo's `.ai-readiness.jsonc` (created if missing) so the next audit keeps it. Ctrl+C stops the server.

## Print the chat summary

```bash
node ai-repo-readiness-audit/scripts/summary.mjs docs/ai-native-audit.json
```

Prints the summary the skill ends with, at most 50 columns wide. It never opens the report: the agent does, then passes `--opened` to drop the "Open the report in a browser:" line. `--top [n]` lists the report's Fix next picks. When the audit ran in a shallow clone (`git_history` in the JSON), it warns which checks read too little history and suggests `git fetch --depth=500`.

## Run the full audit skill against this repo

Use the installed skill:

```text
/ai-repo-readiness-audit
```

Output is written to `docs/ai-native-audit.json` and `docs/ai-native-audit.html`.

## Adding a new skill package

1. Create a top-level directory: `<skill-name>/SKILL.md`
2. Add frontmatter with `name:` and `description:` fields
3. Add a `references/` subdirectory if the skill has multiple phases
4. Copy to `~/.agents/skills/<skill-name>/` and symlink from `~/.claude/skills/`

## Pre-commit hook

Installed automatically by `script/setup` (or `npm install`). Formats staged `.mjs` / `.js` / `.json` / `.jsonc` with Prettier (rejects partially staged matches), lints staged `.md` files, and runs `npm test` when scripts, tests or `checks.md` change. To run manually:

```bash
.githooks/pre-commit
```

To skip (not recommended):

```bash
git commit --no-verify
```

## Releases

The skill has one semantic version, `metadata.version` in the frontmatter of `ai-repo-readiness-audit/SKILL.md`. The audit records it as `skill_version` in the facts, the audit JSON and the deterministic report, and the HTML header shows it as **Version**, so you can tell which release scored a report.

Every merge to `main` bumps it. `.github/workflows/release.yml` reads each merge's conventional-commit header (the PR title, since `main` only takes squash merges), bumps the version once per merge since the last `vX.Y.Z` tag, commits `chore(release): vX.Y.Z` to `main`, tags it and publishes a GitHub release with generated notes:

| Merged commit | Bump |
| --- | --- |
| `type!: …`, `type(scope)!: …`, or a `BREAKING CHANGE:` footer | major |
| `feat: …` / `feat(scope): …` | minor |
| anything else (`fix`, `docs`, `refactor`, `chore`, no type) | patch |

The workflow works from `main`'s state rather than the push that started it. When several merges land before it runs (GitHub keeps only one waiting run), the next run bumps once for each of them in order and makes one release. Re-running it, or the run its own bump commit starts, finds nothing new and only creates the latest tag's release if it's missing.

Don't bump the version in a PR yourself. If a PR does set it by hand (say, to jump to `2.0.0`), the release workflow sees that version has no tag yet and releases it as it is, without bumping again. To try the bump locally:

```bash
node .github/scripts/bump-version.mjs --current   # print the version
COMMIT_MESSAGE="feat(report): x" node .github/scripts/bump-version.mjs   # bump for one commit message
git log --reverse --format='%B%x00' "$(git describe --tags --abbrev=0)..HEAD" > /tmp/merges
node .github/scripts/bump-version.mjs --from-log /tmp/merges   # bump as CI would
```

### Plugin manifests

Claude Code and Codex install the skill as a plugin from three generated files: `.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json` and `.codex-plugin/plugin.json`. `.github/scripts/plugin-manifests.mjs` writes them from `ai-repo-readiness-audit/SKILL.md` (its name, description and version), and the version bump rewrites them, so the release commit carries the new version. Don't edit them by hand. After changing the skill's frontmatter, regenerate them:

```bash
node .github/scripts/plugin-manifests.mjs           # rewrite them
node .github/scripts/plugin-manifests.mjs --check   # what the tests run
```

On a PR that touches them or the skill's frontmatter, `.github/workflows/plugin-manifests.yml` installs the skill from them with the Claude Code and Codex CLIs and fails if either harness doesn't load it. The CLI versions it uses are pinned in `.github/plugin-clis/package-lock.json`, and Dependabot proposes updates to them.

### Pushing to `main`

`main`'s ruleset only accepts changes through pull requests, and the workflow's own `GITHUB_TOKEN` can't bypass that, so the release job pushes with a short-lived [Octo STS](https://github.com/octo-sts/app) token instead:

- The Octo STS GitHub App is installed on the `liatrio-labs` org and is on the `main` ruleset's **Bypass list** (Always allow).
- `.github/chainguard/main-release.sts.yaml` is the trust policy. It lets only `.github/workflows/release.yml` running on `main` in this repo mint a token, with `contents: write`. The job asks for it with `id-token: write`.
- Commits and tags are authored by `octo-sts[bot]`. Unlike `GITHUB_TOKEN` pushes, its pushes start other workflows, so the bump commit starts another release run, which finds nothing new and stops.

No secrets or variables are needed. If the token exchange fails, the job's first step fails with an HTTP 403: check the trust policy on `main` (Octo STS caches it for about 5 minutes) and that the app is still on the bypass list.

Once the repo is public, a second job attaches the skill to each release as `ai-repo-readiness-audit-vX.Y.Z.tar.gz` (a `git archive` of `ai-repo-readiness-audit/` at the tag) with a signed build provenance attestation. It uses the workflow's own token and pushes nothing to `main`. To check a downloaded copy came from this workflow:

```bash
gh attestation verify ai-repo-readiness-audit-vX.Y.Z.tar.gz --repo liatrio-labs/ai-repo-readiness-audit
```

## CI and supply chain

`.github/workflows/pr-checks.yml` runs on every pull request to `main`: markdownlint, the `node:test` suites, the Agent Skill validator, [zizmor](https://docs.zizmor.sh/) and [actionlint](https://github.com/rhysd/actionlint) over the workflows, and, once the repo is public, GitHub's dependency review (it fails on a new dependency with a moderate or worse advisory).

Actions use version tags locked to commits in `.github/workflows/actions.lock` (`gh actions-lock`; CI runs `--verify`), workflows default to `contents: read`, and checkouts don't keep credentials unless a step pushes with them. `.github/dependabot.yml` opens one grouped PR a week for actions, one for npm and one for the plugin check's CLIs, after a 7-day cooldown. To run the workflow checks locally:

```bash
pip install zizmor actionlint-py
zizmor --offline .github/workflows && actionlint
gh actions-lock --verify   # after: gh extension install github/gh-actions-lock
```

## Readiness audit refresh

`.github/workflows/readiness.yml` re-runs the `ai-repo-readiness-audit` skill on this repo with the agent (`anthropics/claude-code-action`, unattended, model `claude-sonnet-5-5`, `--max-turns 100`, 45-minute job timeout), so judgment checks are scored by the model, and opens one PR with the refreshed `docs/ai-native-audit.{json,html}`. It is report-only: it never fixes failing checks. The workflow's own steps (score before, the agent's denied calls, the edited-only-the-reports guard, the changed-or-not decision, and the commit, push and PR) are subcommands of `.github/scripts/readiness-refresh.mjs` (`snapshot`, `claude-log`, `verify`, `decide`, `publish`; logic in `.github/scripts/lib/readiness-refresh.mjs`, tests in `tests/scripts/readiness-refresh.test.mjs`), so the YAML only calls them.

- **Triggers:** a weekly `schedule` (Sunday 22:00 UTC) and `workflow_dispatch`. There is no `push` or `pull_request` trigger, so a merge never starts an audit and forks never reach the credential.
- **Auth:** Workload Identity Federation, through the same `ANTHROPIC_FEDERATION_RULE_ID`, `ANTHROPIC_ORGANIZATION_ID`, `ANTHROPIC_SERVICE_ACCOUNT_ID` and `ANTHROPIC_WORKSPACE_ID` variables as the issue triage workflow. The federation rule's subject must match `schedule` and `workflow_dispatch` runs, not only issue events.
- **PR:** the agent step gets a read-only `GITHUB_TOKEN` (`contents` and `actions`, so CI checks can read runs) and a tool allowlist: it can write only `.ai-readiness/` and the two reports, and run only the skill's scripts by name. The job still has `id-token: write` (Anthropic WIF), and the Octo STS policy matches the workflow rather than a job, so the allowlist is what keeps the agent from the write token. Afterwards the workflow gets an Octo STS token (`.github/chainguard/readiness.sts.yaml`, `contents: write` and `pull-requests: write`), resets `chore/audit-refresh` from `main`, commits the two reports, force-pushes only that branch with `--force-with-lease`, and opens or updates the one PR with the before and after score. The Octo STS app needs Pull requests: write, a one-time org admin step. Using this token rather than `GITHUB_TOKEN` makes the PR's own checks run.
- **Guardrails:** the job fails, and opens no PR, if the agent changed anything but the two reports (so never `.github/workflows/` or `metadata.version`), or if the report's `generated_at` isn't newer than `main`'s (the agent wrote nothing). It opens no PR when the scores and every check's status match `main`'s report.
- **Skill version:** the skill runs from the checked-out tree, so a change to the skill is audited with its own changes.

To try it, run **Readiness Audit** from the Actions tab (`gh workflow run readiness.yml`).

## Troubleshooting

### The pre-commit hook can't find `markdownlint-cli2` or `prettier`

Run `script/setup`. It installs the linter and formatter and sets `core.hooksPath` to `.githooks`.

### The HTML snapshot test fails

`render-report.mjs` output changed. If the change is intended, review the diff and run `UPDATE_SNAPSHOTS=1 npm test`. If not, the diff shows what broke.

### The top-level keys test fails

The audit output's top-level keys changed. Bump `SCHEMA_VERSION` in `audit.mjs`, then run `UPDATE_SNAPSHOTS=1 npm test`.

### A docs test fails on a path

The doc-refs test checks that every path and link in `README.md`, `AGENTS.md`, `CONTRIBUTING.md` and this guide resolves. Fix the path, or `git add` the new file it points to.

### Validate Agent Skill fails in CI

Run the same validator locally:

```bash
pip install "git+https://github.com/agentskills/agentskills.git#subdirectory=skills-ref"
skills-ref validate ./ai-repo-readiness-audit
```

### CI fails but tests pass locally

- Check you're on Node.js 22, the version CI uses.
- Check that new fixtures and snapshots are committed, not just on disk.
- Read the failing job's log for the first failing test.

### Merge conflicts

Pull requests are squash-merged, so merging `main` into your branch is fine and avoids a force push:

```bash
git fetch origin
git merge origin/main
```

## Related docs

- [ARCHITECTURE.md](./ARCHITECTURE.md): how the skills, scripts and report fit together.
