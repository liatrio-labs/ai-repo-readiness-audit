# Repo Config

`.ai-readiness.jsonc` at the audited repo's root is optional: an escape hatch
for repos the scan can't read accurately, not a file every repo needs.
`audit.mjs` and `deterministic-report.mjs` honor it on every run with no agent
involved; an agent running the audit uses it, only asks about what it leaves out,
and saves the answers it gets (see Saving answers).

It is not a way around the checks. If a detector misses a common layout, fix
the detector. If a check fails, improve the repo. Use `paths` for real but
unusual locations and `skips` for checks that don't fit the repo.

## The file

- **Creating it.** `audit.mjs --init-config --write` writes a commented template
  with every key `null` or `[]`, and never overwrites an existing file.
  `--init-config` alone prints it. Audit runs write it only with
  `--save-config` (see Saving answers).
- **Location.** The repo root, or any path inside the repo passed with `--config <path>`.
- **Syntax.** JSON with `//` and `/* */` comments and trailing commas. A file
  that can't be parsed stops the run with exit code `5`.
- **Invalid values.** Unknown keys, unsupported values, missing paths and
  skips without a reason are ignored and listed in `config.warnings`; the run
  continues.
- **Defaults.** `null` or `[]` means built-in behavior.

## `answers`

The pre-flight answers (SKILL.md Step 2). Each key has an `audit.mjs` flag of
the same name with dashes (`--harnesses claude-code,cursor`, `--ai-review yes`,
`--planning-workflow jira`) that takes the same values. Flags beat the config;
`answer_sources` in the facts records where each answer came from (`flag`,
`config`, or with `--unattended` `inferred` or `not-found`). An invalid
flag value is dropped and listed in `config.warnings`.

| Key | Values | Question |
| --- | --- | --- |
| `harnesses` | list of `claude-code`, `cursor`, `windsurf`, `aider`, `codex`, `copilot`, `gemini`, `other` | 3, target harnesses |
| `monorepo` | `"no"`, or package globs such as `["packages/*", "apps/*"]` | 4, monorepo |
| `ai_review` | `yes`, `partially`, `no` | 6, AI code review on PRs |
| `ai_review_model` | `different-model`, `fresh-context`, `same-agent`, `unsure` | 6, where that review runs |
| `planning_workflow` | `github-issues`, `gitlab-issues`, `jira`, `linear`, another place (short text), `no` | 7, whether the team writes specs that document what to build, and where they live (`nowhere` or `none` is read as `no`; text naming GitHub or GitLab counts as their issues; an older `yes` still Passes). Another place than GitHub or GitLab issues makes Check `issue-acceptance-criteria` N/A |
| `error_tickets` | `yes`, `some`, `no` | 8, errors open tickets (Check `errors-become-work`) |
| `code_health` | `yes`, `partially`, `no` | 11, a code health platform checks complexity and duplication on PRs, even one set up only in the host app (Check `code-health-watched`; see App-only code health platforms) |
| `required_checks` | `yes`, `no` | 9, branch protection requires every CI check (Check `required-ci-checks`, offline) |
| `secret_scanning` | `push-protection`, `scanning`, `no` | 10, the host scans pushes for secrets (Check `secrets-scanning`, offline) |

## Saving answers

The skill saves the answers the user gives by default (SKILL.md Step 2b):
`audit.mjs --save-config` fills the run's answer flags into the file before
reading it.

- With no file, it writes the template first, then the answers.
- It writes an answer only where the file has the key missing, `null` or `[]`.
  Comments, `paths`, `skips` and every value the user set stay as they are; a
  flag that differs from a set value is used for the run but not saved.
- When no answer is new, the file isn't rewritten.
- `--no-save-config` writes nothing and records that the user opted out; it
  wins over `--save-config`.

The facts' `config_save` says what happened, `{ path, status, found, created,
saved, kept }`, with `status` `saved`, `unchanged`, `opted-out`, `refused` or
`unattended` (`null` with none of the flags). `refused` means the config path is a symlink, which
is never written through, so nothing was saved. `unattended` means the run had
`--unattended` (see Unattended runs), which saves nothing. `write-audit.mjs` copies it into the audit JSON, and the
closing summary reports it.

## Unattended runs

When no one can answer (a headless agent, CI, a routine), the agent infers what
it can and reruns with `--unattended` (SKILL.md Step 2). Headless, the skill
runs as is:

```bash
claude -p "run the AI readiness audit"
```

In Claude Code's print mode (`claude -p`, the SDK) there's no `AskUserQuestion`
tool, which the skill reads as unattended. To force it in any harness, or in a
script, set `AI_READINESS_UNATTENDED=1`:

```bash
AI_READINESS_UNATTENDED=1 claude -p "run the AI readiness audit"
```

`audit.mjs` runs unattended with `--unattended`, with `AI_READINESS_UNATTENDED`
set to anything but `0`, `false`, `no` or `off`, or with a truthy `CI` (which CI
providers set). `AI_READINESS_UNATTENDED=0` turns the `CI` trigger off.
`deterministic-report.mjs` never runs unattended: it leaves unanswered checks
not evaluated. Then:

- Each answer flag counts as inferred: `answer_sources` says `"inferred"`, and
  evidence cites it as `(inferred)`. Config answers are used as usual.
- An answer neither a flag nor the config gives is not found
  (`answer_sources`: `"not-found"`). The script never assumes a value: each
  check that needs it is a `final` N/A whose evidence starts `Unverified:`,
  names the answer and says what the scan looked at.
- Nothing is saved, even with `--save-config`, since no one confirmed the answers.
- The facts' `unattended` block, copied into the audit JSON and the summary,
  gives the `trigger` (`flag`, `env:AI_READINESS_UNATTENDED` or `env:CI`) and
  lists the inferred keys and each not-found key with the checks it left N/A.
  A not-found answer no check needed is left out.

| Answer | Checks N/A when it isn't found |
| --- | --- |
| `harnesses` | `agents-md-only-instruction-file` (CLAUDE.md-only setups), `long-form-doc-references`, `skills-in-every-harness`, `mcp-server-docs`, `destructive-action-guardrails`, `no-go-zones`, `agent-tool-hooks`, `mcp-on-demand`, `mcp-scoped`, `agent-sandbox` |
| `monorepo` | `nested-agents-md`, `monorepo-skill-scoping` |
| `ai_review` | `ai-code-review`, `independent-ai-review`, unless `code_review.ai_review_inferred` settles it (`needs_user_confirmation: false`) |
| `ai_review_model` | `independent-ai-review`, when `ai_review` is `yes` or `partially` |
| `planning_workflow` | `planning-workflow`, `issue-acceptance-criteria` |
| `error_tickets` | `errors-become-work`, when a tracked app has no ticket integration in the repo |
| `required_checks` | `required-ci-checks`, when neither `--online` nor `.github/settings.yml` shows branch protection |
| `secret_scanning` | `secrets-scanning`, when there's no scanner in CI or pre-commit and `--online` didn't read the host |

The briefing checks keep their usual `candidate` when the briefing pick turns
on a harnesses answer that wasn't found.

`code_health` isn't in the table: it only adds coverage the scan can't see, so
without it Check `code-health-watched` keeps the scan's verdict.

## Answer cross-checks

Scoring uses the answers as given, but the scan checks each supplied one and
lists clear contradictions in `answer_discrepancies` (facts and
`config_applied`) as `{ key, answer, source, found, note }`. An agent run
raises each with the user; nothing changes the config without their consent.

| Key | Flagged when |
| --- | --- |
| `harnesses` | A harness in `inventory.harness_files.suggested_harnesses` is missing |
| `monorepo` | `"no"` while `suggested_monorepo` is true, or globs while it is false and no project root matches them |
| `ai_review` | `"no"` while `ai_review_inferred.configured` is true |
| `ai_review_model` | `different-model` against `model_separation: "same"` (Claude Code harness), or `same-agent` against `"different"` |
| `error_tickets` | `"no"` while a Terraform or workflow ticket integration exists |
| `code_health` | `"no"` while a code health platform config or CI scan is in the repo (`momentum.code_health.platforms`) |
| `required_checks` | `"no"` while `.github/settings.yml` declares required status checks |
| `secret_scanning` | A value other than what `--online` read from the host (`online.secret_scanning`) |

## App-only code health platforms

Check `code-health-watched` finds a code health platform by its config file
(`sonar-project.properties`, `.codeclimate.yml`, `.codacy.yml`,
`.deepsource.toml`, `.qlty/qlty.toml`) or a scan step in CI. A platform set up
only in the host app leaves neither: SonarQube Cloud Automatic Analysis through
the GitHub App, or Codacy, DeepSource or Code Climate turned on from their
dashboard, analyzes every pull request with no file in the repo. Without an
answer the check can't see it and Fails. Set `answers.code_health` (flag
`--code-health`) when such a platform runs:

| Answer | Check `code-health-watched` |
| --- | --- |
| `yes`: it analyzes complexity and duplication on every PR in every app | Pass |
| `partially`: only some apps, or not every PR | Partial, or the scan's Pass when PR analyzers already cover every app |
| `no`: no platform watches PRs | The scan's verdict |

The answer only adds coverage: a platform config or PR analyzer the scan finds
still counts, whatever the answer. Evidence starts with the answer and its
source, such as `answers.code_health: "yes" (config)`. A `"no"` while the repo
holds a platform config or CI scan is listed in `answer_discrepancies`.

```jsonc
"answers": {
  // SonarQube Cloud Automatic Analysis runs from the GitHub App on every PR.
  "code_health": "yes"
}
```

## `paths`

Extra places the detectors look. Entries are repo-relative files or directories
that resolve inside the repo; globs are not supported. A list adds to the built-in search, so
what's found there counts toward the checks as if it were in a standard place.
`{ "replace": [...] }` uses only the listed paths (`hooks` still reads hook-framework configs).

| Key | What it holds | Feeds |
| --- | --- | --- |
| `docs` | Documentation roots beyond `docs/`, `doc/`, `documentation/`, `.github/` | `documentation_set` |
| `arch_docs` | Architecture docs, whatever their filename | `doc_classification` |
| `dev_docs` | Build, test and run guides, whatever their filename | `doc_classification` |
| `adr` | Architecture decision record directories | `doc_signals.adr_dirs` |
| `specs` | Spec roots | `specs` (left out of the documentation set) |
| `ci` | CI config files or directories discovery misses | `guardrails.ci_workflows`, `security_gates` |
| `hooks` | Git hook directories | `guardrails.pre_commit` |
| `skills` | Directories holding skill packages | `skill_packages` |
| `codeowners` | Ownership files (CODEOWNERS, OWNERS) | `code_review.ownership` |

## `skips`

Checks the team sets aside, keyed by check ID: `{ "reason": "..." }`. IDs are
the stable kebab-case keys in `scripts/lib/checks.json` (and next to each title
in `references/checks.md`); the report shows only titles and numbers, so
people ask the agent to add a skip and it looks up the ID. A number, or an ID
that isn't a check, is ignored with a warning. `reason` is required; any other field, such as `status`, is dropped with a
warning. A skip can't declare a check passed.

The scanner and the agent still score a skipped check; its verdict gains
`skip: { reason }`. Reports leave skipped checks out of the counts and ARM
scores like N/A, and can show them counted. Remediation doesn't treat them as
work.

Write a reason a reviewer can check, and revisit it when the repo changes.

## Examples

Docs live in `handbook/`:

```jsonc
"paths": {
  "docs": ["handbook"],
  "arch_docs": ["handbook/system-design.md"],
  "dev_docs": ["handbook/local-setup.md"]
}
```

Azure Pipelines definitions under `build/pipelines/`:

```jsonc
"paths": {
  "ci": ["build/pipelines"]
}
```

A docs-only repo with nothing to run or release:

```jsonc
"skips": {
  "coverage-floor": { "reason": "Docs-only repo: no code to cover." },
  "structured-observability": { "reason": "Docs-only repo: no running service to observe." },
  "pipeline-releases": { "reason": "Docs-only repo: published by the wiki sync, not released." }
}
```
