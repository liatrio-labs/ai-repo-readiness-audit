# Verdicts and Facts

`scripts/audit.mjs` emits repo facts plus a top-level `verdicts` key that scores
the checks it can compute. Load this reference for the verdict contract, the
pre-flight flags, or to look up what a facts key holds.

## How a check is scored

`audit.mjs` parses the flags and calls `scripts/lib/harness.mjs`, which gathers
the facts and then `buildVerdicts` (`scripts/lib/verdicts.mjs`). A scripted or
hybrid check is one file, `scripts/lib/checks/<id>.mjs`, exporting
`check`. The answer-decided AI checks `ai-code-review`,
`independent-ai-review` and `human-review` are files too. The other AI checks
have no module.

```text
export const check = {
  id,                              // the checks.json id, and the file name
  needs: ["json.path", ...],       // facts that must be non-null, or no verdict
  inputs: ["json.path", ...],      // paths cited; defaults to needs
  scoreAnyway: (facts) => bool,    // optional, briefing checks only
  score: (facts, ctx) => verdict,  // or null while an answer is still open
}
```

The harness loads every top-level file under `lib/checks/` that exports
`check`. Shared helpers live in `scripts/lib/checks/lib/<topic>.mjs`.
`checks.json` keeps the report order, phase, title, method, why, gate,
briefing and tip. A check file does not reorder the report or change the
method.

`score` returns `{ status, evidence, remediation }`, `null` when an answer is
still open, or a verdict with `confidence` set when one result is special.
It does not reimplement the policy in `buildVerdicts`: briefing Fail/N/A,
unattended N/A, remote-workflow `Incomplete:` demotion, hybrid and gate
candidacy, the 200-character clip, or skips.

A check that needs a fact the engine does not gather yet adds that fact in a
detector (or a function the existing detector calls) and points `needs` at the
path. Detectors stay on the ordered list in `harness.mjs`, so one scan serves
every check that reads it. The new path is listed under Facts keys below.

## Verdict shape

```text
verdicts: {
  "<check-id>": { status, evidence, remediation, confidence, inputs, skip? }
}
```

Verdicts are keyed by the check's stable `id` (`scripts/lib/checks.json`). The
audit JSON rows carry it as `id`, next to `number`, the check's place in
report order, which changes when checks are added or removed.

| Field | Meaning |
| --- | --- |
| `status` | `Pass`, `Partial`, `Fail` or `N/A`, per the rule in `checks.md` |
| `evidence` | Up to 200 chars citing JSON fields or `file:line` |
| `remediation` | One sentence of up to 200 chars; `null` on `Pass` and `N/A`, except a recommended check's `N/A` (Check `domain-glossary`), which keeps its suggestion |
| `confidence` | `final` or `candidate` (see below) |
| `inputs` | The JSON paths the verdict was computed from |
| `skip` | `{ reason }` when the repo config skips the check; the other fields are unchanged |

The script omits a check when its input facts are `null`, or it has no scorer.
Omitted checks are scored by judgment.

Briefing checks (`briefing: true` in `checks.json`, such as `agents-md-under-100-lines` and `no-go-zones`)
read `briefing.file`. When `briefing.state` is `differ` they all
Fail with `Not yet: <reason>`, and when it's `none` they're N/A, citing
`briefing.state` and `briefing.reason` (rules in `checks.md`, Check `agents-md-only-instruction-file`).
Check `no-go-zones` still scores when committed config blocks edits.

## Confidence

- **`final`:** copy `status`, `evidence` and `remediation` verbatim. To
  disagree, start the evidence with `Override: <reason>` and cite the fact that
  justifies the new status: a user answer the script could not see, or a file
  the detector missed.
- **`candidate`:** the status is a starting point. Read the cited files, then
  keep or change it. No `Override:` marker is needed.
- **`skip`:** score the check as usual, then copy the `skip` onto it. A skip
  never changes the status, and only the team adds one.

## Repo config

`audit.mjs` loads the optional `.ai-readiness.jsonc` from the repo root, or the
file named by `--config <path>` (repo-relative or absolute; outside the repo exits `5`). The user guide is
`config.md`.

- **Template.** Runs write it only with `--save-config`, which fills in the
  answer flags (`config.md`, Saving answers). `--init-config` prints the template;
  `--init-config --write` creates it at the repo root, and exits `6` without
  touching the file when one is already there.
- **Errors.** A file that exists but isn't a JSONC object exits `5` with the
  reason on stderr. Invalid values are dropped and listed in `config.warnings`;
  the run continues.
- **Precedence.** Answers: flag > config > `null`, per key, recorded in
  `answer_sources`; `answer_discrepancies` lists supplied answers the facts
  contradict (rules in `config.md`), without changing scoring. Skips set no
  result: a scored check gains `skip`, and `config_applied.skips_applied` lists
  every in-scope skip, scored or not.
- **Paths.** Each `paths` key adds repo-relative files or directories to a
  detector's built-in search; `{ "replace": [...] }` uses only those. The
  config file itself is excluded from every tracked-file scan.

## Pre-flight flags

| Flag | Values | Effect |
| --- | --- | --- |
| `--harnesses` | Comma list: `claude-code`, `cursor`, `windsurf`, `aider`, `codex`, `copilot`, `gemini`, `other` | Checks `long-form-doc-references`, `skills-in-every-harness` and `mcp-on-demand` become `final`, and so do Check `agents-md-only-instruction-file` and the briefing checks when the briefing pick depends on harnesses; Checks `mcp-server-docs`, `agent-tool-hooks`, `mcp-on-demand`, `mcp-scoped` and `agent-sandbox` are scored per harness |
| `--monorepo` | `no`, or package globs (e.g. `packages/*,apps/*`) | Check `nested-agents-md` becomes `final` and globs are matched against tracked dirs |
| `--unattended` | none | Also set by `AI_READINESS_UNATTENDED=1` or a truthy `CI` (`AI_READINESS_UNATTENDED=0` turns that off). No one can answer: answer flags count as inferred, each answer left unset is not found and makes the checks that need it a `final` N/A starting `Unverified:` (table in `config.md`, Unattended runs), and `--save-config` saves nothing |
| `--config` | Path to a config file | Read it instead of `.ai-readiness.jsonc` |
| `--init-config` | optional `--write` | Print the config template, or write it at the repo root if none exists, and exit |
| `--online` | none | Ask the host for branch protection through its own CLI (`gh`, `glab`, `az`); Checks `required-ci-checks` and `human-review` become `final` when it answers. It also lists CI runs, read-only, for Check `agents-read-ci`, reads the signed-in identity's push access for Check `agents-trigger-ci`, and on GitHub recent run times for Check `fast-ci`. On GitHub it also reads secret scanning and push protection (Check `secrets-scanning`), and the hosted apps that report checks on recent commits, such as SonarQube Cloud's automatic analysis (Check `code-health-watched`), and the reusable workflows CI calls from other repos (`gh api`, see `--remote-workflows`) |
| `--remote-workflows` | A folder of local clones | Read the GitHub reusable workflows CI calls from other repos (`uses: owner/repo/.github/workflows/x.yml@ref`) from `<dir>/<owner>/<repo>/` or `<dir>/<repo>/` (the clone's checkout, not the `@ref`), before `--online` tries the host. Without either, they're not read; see `ci_workflows.remote_workflows` |

Flags with a value accept `--flag value` or `--flag=value`; all combine freely.
Without `--online` the script makes no network calls. `answers` holds
the answer keys (`harnesses`, `monorepo`, `ai_review`, `ai_review_model`,
`planning_workflow`, `error_tickets`, `code_health`, `required_checks`, `secret_scanning`) merged from flags and the
config; `null` means neither gave one.

Without a `harnesses` answer, Checks `long-form-doc-references`, `skills-in-every-harness`, `agent-tool-hooks`, `mcp-on-demand`, `mcp-scoped` and `agent-sandbox` assume Claude Code is
targeted and are `candidate`, and Check `agents-md-only-instruction-file` and the briefing checks take the harnesses the
repo has config for, as `candidate` when the briefing depends on them. Without a `monorepo` answer, Check `nested-agents-md` is a
`candidate` built from `inventory.projects`. Checks `mcp-server-docs`, `agent-tool-hooks`, `mcp-scoped` and `agent-sandbox` stay `candidate` either way.

## Script-only report

`scripts/deterministic-report.mjs` runs `audit.mjs` (passing `--harnesses`,
`--monorepo` and `--config` through, and exiting `5` on a bad
config) and writes an audit JSON plus HTML with
no model involved. Only `final` verdicts are scored, copied verbatim. Every
other check goes in `not_evaluated[]` as `{ id, number, section, title, arm,
reason, note }`, where `reason` is `candidate`, `judgment` or
`inputs-missing`. Those count toward no total or phase score.

Pre-flight answers are never guessed from `suggested_*`: without flags or
config answers, Checks `agents-md-under-100-lines`, `long-form-doc-references`, `nested-agents-md` and `skills-in-every-harness` are `candidate`. Config-skipped
checks keep their verdict and `skip`; `summary` leaves them out (in
`summary.skipped`) and `summary_without_skips` counts them. The JSON adds
`mode: "deterministic"`, `answers`, and `summary.evaluated`, `summary.total`
and `summary.not_evaluated` (counts per reason); the narrative is a fixed template.

| Flag | Effect |
| --- | --- |
| `--out <file.json>` | Output path; HTML goes beside it. Default `docs/ai-native-audit.deterministic.json` |
| `--include-candidates` | Adds `candidate: { status, evidence, remediation }` to not-evaluated candidates, shown as unconfirmed |
| `--fail-on fail\|partial` | Exit `4` when an evaluated, unskipped check is Fail (or Fail/Partial) |

Two runs on the same commit with the same flags differ only in `generated_at`.

## Facts keys

All paths use forward slashes. Detection is keyword- and filename-based: high
confidence, not maximal recall.

### Run metadata

- `schema_version`, `generated_at`, `repo_root`, `git_repo`, `host_platform`.
- `skill_version`: the skill's semantic version, `metadata.version` in its `SKILL.md`; `null` when that has none.
- `repo_identity`: `{ host, owner, repo }` from the `origin` remote (GitHub, GitLab, Bitbucket, Azure DevOps), or `null`.
- `repo_first_commit_iso`: date of the oldest root commit; `null` in shallow clones.
- `git_history`: `shallow` (from `git rev-parse --is-shallow-repository`) and, in a shallow clone, `commits` (how many it holds), `checks` (the in-scope checks that read history, by ID: `commit-and-branch-conventions`, `docs-match-code`, `skills-versioned`, `agents-in-history`, `readiness-re-run`), `deepen_command` (`git fetch --depth=500`, a bounded deepen rather than `--unshallow`) and `warning`, one line to relay that names those checks by title. In a full clone `checks` is `[]` and the rest `null`. Those checks' evidence starts "Shallow clone, history cut off" and the verdicts history could change are `candidate`; `write-audit.mjs` and the deterministic report copy `git_history` into the audit JSON when `shallow`, and `summary.mjs`, `worklist.mjs` and `docs-judge-input.mjs` print the warning.
- `answers`, `answer_sources`, `verdicts`: see above. A verdict an answer no one could find left N/A carries `not_found: "<answer key>"`.
- `unattended`: when the run is unattended, `{ trigger: "flag" | "env:AI_READINESS_UNATTENDED" | "env:CI", inferred: [answer key], not_found: { "<answer key>": [check id] } }`; `null` otherwise.
- `config`: `path`, `found`, `version`, `answers` (each key or `null`),
  `paths` (each `{ paths[], replace }`), `skips` (`{ "<check-id>": { reason } }`)
  and `warnings[]`.
- `arm_map`: `{ "<check-id>": { phase, criterion } }` for every in-scope check: its phase slug and ARM criterion name from `scripts/lib/checks.json`, where each check sits under one criterion.

### `inventory` (always gathered)

- `ecosystems`: `languages[]` (`{ language, files, percent }`), `primary_language`, and `detected[]` with `{ name, detected_by, manifests[], lockfiles[], typecheck: "compiler"|"optional"|"none", dep_audit_tools[] }` for node, python, go, rust, jvm, dotnet, ruby, php, elixir, swift, cpp, zig, terraform and shell.
- `task_runners[]`: `{ file, runner, targets: { name: body } }` for package.json, Makefile, justfile, Taskfile, mise, pyproject (poe, hatch, scripts), tox, composer, deno and cargo aliases. Pre-commit and CI text is expanded through these before tool classification.
- `linter_configs[]`: `{ tool, paths[], count }` for linter, formatter and type-checker configs.
- `harness_files`: `files[]` (`{ harness, pattern, paths[], count }`) and `suggested_harnesses[]` for the Step 2 prefill.
- `projects`: project roots from manifest markers (`list[]`, each with `agents_md` and `claude_md` state; `claude_md.loads_agents_md`: Claude Code loads the dir's AGENTS.md, directly with no CLAUDE.md or through one that imports or links to it; `instruction`: the dir's setup as Check `nested-agents-md` scores it, below), `workspaces[]` (`{ file, tool, kind: "packages"|"build", members[], matched_projects }`), and `suggested_monorepo` with `suggested_monorepo_reason` for the Step 2 prefill.

### AGENTS.md and docs (Foundations, Wayfinding)

- `agents_md`: `exists`, `actual_name`, `canonical_casing`, `line_count` (AGENTS.md alone), `imports[]` (`{ path, lines }`: files it `@`-imports, nested up to four hops, each once), `unresolved_imports[]` (`file:line @ref` for missing or out-of-repo imports) and `total_lines` (`line_count` plus the imports; Checks `agents-md-under-100-lines` and `agents-md-skill-extraction`).
- `briefing`: `file` (what the briefing checks and the other AGENTS.md readers read, or `null`), `state` (`read`, `differ` or `none`), `reason`, `harnesses` with `harness_source` (`answers`, `repo config` or `default`, which is Claude Code), `harness_dependent`, `line_count` of what's read, and its `imports`, `unresolved_imports` and `total_lines` as for `agents_md`, `code_blocks[]` (`{ path, line, lines, lang, script }` for every fenced or indented block in the file, its doc imports and, when Claude Code alone is targeted, a CLAUDE.md's own lines and its other doc imports; `script`: it opens with `#!`; Check `no-long-code-blocks`), `code_block_files` (the files those blocks were read from), and `setup`: `kind` (`none`, `agents_only`, `linked`, `import_extra`, `unlinked`, `claude_only`), `agents`, `canonical`, and `claude[]` per CLAUDE.md file (`path`, `role`: `link`, `import_extra` or `unlinked`, `via`, `exact`, `import_line`, `extra_count`, `extra_lines` up to 5, `is_copy`). Package setups (Check `nested-agents-md`) have the same fields plus `hidden_by`: a CLAUDE.md above the package that hides its AGENTS.md from Claude Code.
- `claude_md`: `exists`, `is_symlink`, `symlink_target`, `matches_agents_md`, `matches_agents_md_case_insensitive`, `canonical_casing`, `is_regular_file_copy` (a regular file with AGENTS.md's content), `imports_agents_md`, `imports_agents_md_case_insensitive`, `import_line` (an `@AGENTS.md` / `@./AGENTS.md` line outside code and HTML comments), and `dot_claude_md` (`.claude/CLAUDE.md`: `exists`, `loads_agents_md`, `via`, `import_line`, `case_only`, `is_copy`).
- `agents_md_references`: `all_refs` (`@<path>` and relative refs), `same_repo_url_refs` (absolute URLs back into this repo), `referenced_paths`, `unreferenced_doc_paths`, `broken_refs`, `broken_same_repo_urls`.
- `agents_md_hygiene`: `code_fence_lines`, `code_blocks`, `placeholder_hits`.
- `agents_md_signals`: read from `briefing.file`. `discoverable` (Check `agents-md-non-discoverable`), `glossary` (`domain-glossary`), `conventions` (`commit-and-branch-conventions`), `docs_upkeep` (`docs-kept-current`), `destructive` (`destructive-action-guardrails`: prose hits, and `harness_guards` with each settings file's covered commands in `rules` and the hooks to confirm in `confirm`), `tool_directions` (`skill-and-tool-direction`), `monorepo_packages` (19, with `--monorepo` globs: `dir_count`, `clean_count`, `truncated` and `dirs[]`, each a package setup; dirs that pass under any harness come last).
- `documentation_set`: `files[]` (`path`, `sources`, `line_count`, `under_500_lines`, `code_blocks`, `placeholder_hits`), `discovery` (README links, AGENTS.md refs, dirs scanned), exclusion counts, and `excluded_generated`. ARM's own outputs (`docs/ai-native-audit.{json,html,md}`, `docs/ai-native-audit*` copies such as `.deterministic`, `docs/ai-native-remediation.md`) are never read as docs, here or by any other doc scanner.
- `doc_classification`: `architecture_candidates` and `development_candidates` by filename.
- `doc_signals`: `architecture[]` (design headings, and `top_dirs`: how many top-level folders the doc names, with `missing[]`), `architecture_scan` (`read`, `total`, `truncated`: docs read for design headings, capped at 300), `adr_dirs[]` (adr, decisions and rfcs folders, and `paths.adr`), `development[]` (resolved and unresolved commands), and `build_ci` (Check `development-guide`): build commands documented in the README, dev guides and AGENTS.md vs CI steps, with `status` `match`, `differs`, `no-ci` or `not-documented`.
- `lint_conventions`: `naming[]` and `imports[]` (`{ tool, path, rule }`) for naming and import-order rules in ESLint, Biome, Ruff, isort, golangci-lint, Checkstyle and RuboCop configs (Check `coding-standards`).

### Skills (Wayfinding)

- `skill_packages`: `detected`, `packages[]` (`path`, `name`, `description`, `has_description`, `body_lines` and `stub` (Check `skills-cover-org-knowledge`: non-heading lines past the frontmatter, and whether there are none or only filler), `git_tracked`, `committed` (the SKILL.md is in HEAD, not only staged), `last_commit_iso`, `engine_copy` (a committed copy of this audit skill under a dot dir, general-purpose for Check `skills-cover-org-knowledge`)), `untracked[]` (`{ path, name }`), `all_have_descriptions`, `all_git_tracked` (every package found is tracked). Found under each harness skills folder at the root (`SKILL_SEARCH_ROOTS`), top-level `<name>/SKILL.md`, and the committed packages Check `ships-agent-skills` counts. `packages[]` holds the tracked ones only, as Check `ships-agent-skills` counts them, so `detected` and every check reading it ignore an uncommitted install; those are in `untracked[]`.
- `skills_directory`: `shipped` (Check `ships-agent-skills`: `folders[]` and `plugins[]` as `{ dir, count, packages[] }` from tracked files, `remote_plugins[]` as `{ plugin, source }`, `submodules[]`, `count`, `other[]` / `other_count` for a SKILL.md outside them, and `reach` for Check `skills-in-every-harness`: `packages[]` (real paths of every committed package), `folders` (each harness skills folder that exists, with the real packages it exposes through committed entries and links), `plugins[]` (`{ dir, kinds[], packages[] }`, `plugin.json` being the Agent Plugins manifest) and `copies[]` (same-name packages copied into two root skills folders)), `agents_skills_dir` (`exists`, `skill_count`, `skills[]`) and `claude_skills_symlink` (`exists`, `is_symlink`, `symlink_target`, `points_to_agents_skills`).

### MCP (Wayfinding, Safe Passage)

- `mcp.settings_files[]`: per config file (`.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`, `.gemini/settings.json`, `.codex/config.toml`, `.github/mcp.json`, `.devin/mcp_config.json`, `mcp.json`), with `harness` and `mcp_servers[]`. Which harnesses read each file, and which keys they honor, is in `scripts/lib/verdicts/mcp-harness.mjs`.
- `mcp.global_servers[]`: deduplicated servers with `name`, `command`, `transport`, `env_keys[]`, `header_keys[]`, `var_refs[]`, `literal_value_keys[]` (possible hard-coded secrets; values are never recorded), `tool_filters`, `tools_allowlist`, `always_load`, `defer_tools`, `disabled` and `enabled`.
- `mcp.claude_settings[]`: per `.claude/settings*.json`, enabled/disabled `.mcp.json` servers, `tool_search_env`, `tool_search_denied` and `mcp_permission_rules: { allow, deny, ask }`.
- `mcp.agent_configs[]`: Claude and Gemini subagents (`.claude/agents/*.md`, `.gemini/agents/*.md`) with `harness`, `description`, `tools_specified`, `tools[]` and `mcp_servers[]` (`inline` when the subagent defines the server); plus `agent_configs_dir_exists`.
- `mcp.tool_lists` (`tools:` frontmatter in `.github/` chatmodes, prompts and agents) and `mcp.doc_setup_lines[]` (doc lines that set up a server, with the `harnesses` they name and the `server` they install).
- `mcp.server_docs.servers[]` (Check `mcp-server-docs`): every server from the settings files, subagents and docs, with `origin`, `credential_keys[]`, the doc lines that name it (`mentions[]`) and its keys (`credential_docs[]`).

### `guardrails` (Foundations, Tight Loops)

- `pre_commit`: `detected`, `frameworks[]` (`name`, `config_path`, per-framework `tools`), and `tools: { lint, format, typecheck, test }`. Also `pre_push_only`, `compile` and `compile_pre_push` (per ecosystem), and `unwired_hook_dirs[]` for hook dirs not set as `core.hooksPath`.
- `ci_workflows`: `detected`, `workflows[]`, `other_provider_files[]`, `tools`, and `discovery_counts`. Each entry's `discovery` is `canonical` or `filename-pattern` (high confidence) or `content-sniff` (YAML in CI-like dirs, or a per-package `ci.yml` / `*-pipeline(s).yml` at any depth for providers that run files from any path (Azure, Tekton, Argo), outside example, fixture and vendored dirs, up to 200, matched by marker keys; inspect any that look misclassified).
- `ci_workflows.remote_workflows`: the GitHub reusable workflows in other repos that CI calls (`uses: owner/repo/.github/workflows/x.yml@ref`, and the workflows those call, to `limits.depth` levels). `sources` says where they could be read from (`dir` for `--remote-workflows`, `online` for `--online`; `[]` for neither), `limits` gives the per-run bounds (`files`, `depth`, `bytes`), `read[]` lists `{ uses, source, callers }` and `unread[]` lists `{ uses, status, reason, callers }`, where `callers` are the repo's CI files that reach it and `status` is `not-fetched` (neither source given), `unreachable` (not in the folder, or the host refused: no access, not found), `invalid` (no `@ref`, an expression, or a part with unexpected characters: never fetched) or `limit` (too deep, too many files or too large). A read workflow's lines join each caller's CI text as an include (its `./.github/workflows/…` calls name its own repo at the same ref; its local action paths aren't followed), so its tools are credited to the caller. While any is unread, the CI checks' Fail and Partial verdicts that more CI could raise are `candidate`, with evidence starting "Incomplete:" and `inputs` citing `unread` (`REMOTE_CI_CHECKS` in `lib/verdicts.mjs`).
- `agent_hooks`: `hooks[]` (`{ harness, path, event, matcher, kind }`) and `by_harness` (`paths`, `kinds`) across Claude, Cursor, Gemini, Windsurf and aider; `files[]` and `detected` cover Claude settings only.
- `tests`: `test_directories[]`, `e2e_directories[]`, `smoke_directories[]`; `files` (`total`, `by_ecosystem`, `sample_paths`, `names[]`, `avg_name_words`); `smoke_signals` (Playwright/Cypress configs, healthchecks, smoke files, CI probes, documented smoke commands).
- `coverage`: `{ lint, format, typecheck, test }`, each `{ pre_commit, ci }`.
- `lint_suppressions` (Check `pre-commit-lint`, with Tight Loops in scope): `count`, `source_lines`, `per_kloc`, `by_marker` and `samples[]` (`file:line`).

### CI and security gates (Tight Loops, Safe Passage)

- `security_gates.ci_lifecycle`: `providers[]`, `workflows[]` (`raw_events`, `normalized_events`, `push_branch_limited`: a non-GitHub push trigger limited to named branches, and `push_branch_uncertain` when the config has shapes the script can't settle), `union_events` (push, pull_request, schedule, manual, tag, external, merge_group) and `has_push`, `has_pull_request`, `has_schedule`, `has_manual`, `has_merge_group`.
- `security_gates.sast` / `sca` / `secrets_scanning` / `dependency_audit`: `{ detected, tools[], sources[] }`, each source `{ source: "ci"|"pre_commit", path, tools }`. SAST sources add `runs_on_pr`, `non_blocking` and `non_blocking_lines`.
- `security_gates.required_checks_signals`: `codeowners`, `github_settings_yml`, `dependabot_config`, `renovate_config` (each `{ exists, path }`; `github_settings_yml` adds `branch` (the default branch: origin/HEAD, else the checked-out branch), `branch_entry` (the top-level `branches:` list has one for it) and `required_checks`: for that entry, when its `required_status_checks` lists at least one context, `{ line, branch, kind: "status-checks" }` plus the same job comparison as `online.required_checks` (`contexts`, `required_jobs`, `not_required_jobs`, …); else null) and `owners_files`. Branch protection itself is host-side: see `online`.
- `online`: `{ requested: false, cli }` without `--online`, `cli` being `{ name, found }` for the host's CLI on PATH (null with no remote or reader). With it: `requested`, `host`, `provider` (`github`, `gitlab`, `azure-devops` or `null`) and `status`. `github` is github.com, a host with "github" in its name, or a GitHub Enterprise Cloud subdomain of `ghe.com` (`acme.ghe.com`); `gh` reads any host but github.com with `--hostname`.
  - `"unverifiable"` adds `reason`: the CLI is missing, the first read was refused as not signed in (HTTP 401 or the CLI's sign-in message; no `auth status` pre-check, so an environment token counts), the API said 403/404, or a name failed validation. The run never fails.
  - `ci_read` (Check `agents-read-ci`), for every provider: `{ status: "answered", can_read, runs, command[, reason] }` from listing one CI run, read-only; a 403 is `can_read: false`; a 404, a missing CLI or any other failure is `unverifiable`.
  - `push_access` (Check `agents-trigger-ci`), for every provider: `{ status: "answered", can_push, command }` from a read-only call (GitHub `permissions.push`, GitLab access level 30+), or `unverifiable`. Nothing is triggered.
  - GitHub adds `ci_durations` (Check `fast-ci`): `{ status: "answered", median_minutes, max_minutes, commits, event }`, each commit timed by its slowest completed run over the last 20 pull-request commits (else default-branch pushes); `unverifiable` with no such run.
  - GitHub adds `hosted_checks` (Check `code-health-watched`): `{ status: "answered", apps[], commits_read, runs_seen[, partial] }`, or `unverifiable` with a `reason` when no check-runs read answered. It reads the check runs (one page) and combined commit status of the default branch's head and of the heads of the 3 most recently updated pull requests (at most 9 read-only calls). `apps[]` is `{ name, kind, checks[], seen_on[] }` for each allowlisted app that reported (`seen_on`: `default branch`, `pull request`); `runs_seen` counts every check run and status read; `partial` is the first read that failed when another answered. Empty lists and 403s never fail the run.
    The allowlist is `HOSTED_CHECK_APPS` in `scripts/lib/detectors/online.mjs`, one entry per app (`name`, `kind`, GitHub App slugs, and a pattern for the check run name or status context; a GitHub Actions check run never matches by name). `kind: "code-health"` (SonarQube/SonarCloud, Codacy, Code Climate, DeepSource, Qlty) counts for Check `code-health-watched`; `ai-review` (CodeRabbit, Cursor Bugbot, Greptile) and `security` (Snyk, GitGuardian) are recorded for the model and score nothing. To recognize another app, add an entry.
  - GitHub adds `secret_scanning` (Check `secrets-scanning`) whenever the repo call answered, whatever `status` is: `{ status: "answered", scanning, push_protection }`, or `unverifiable` with a `reason` when the response has no `security_and_analysis` (GitHub sends it only to admins).
  - `"answered"` adds `default_branch`, `complete` (false when GitHub's classic protection couldn't be read and only rulesets answered), `required_checks` and `reviews: { approving_review_count, code_owner_reviews }`.
  - `required_checks.kind` is `status-checks` (GitHub: `contexts[]`, `required_jobs[]`, `not_required_jobs[]`, `unknown_contexts[]`, `unmatchable_jobs[]` and `called_workflow_jobs[]` (`{ job, contexts }` for jobs with `uses:`), compared with the jobs of workflows that run on pull requests; a job whose name contains a `${{ … }}` expression can't be matched by text and is listed in `unmatchable_jobs[]` by id), `pipeline-must-succeed` (GitLab) or `build-validation` (Azure DevOps: `blocking`, `optional` policy counts). GitHub also keeps the raw `classic` and `rulesets` answers.
- `security_gates.workflow_timeouts[]`: `{ path, provider, values[], values_detail[] }`, minutes normalized across providers.
- `ci_access`: lines in agent/dev docs with CI `read_commands`, `trigger_commands`, `push_ci_lines`, `push_lines`, `ci_mentions` and `host_cli_mentions`; `ci_mcp_servers`; `manual_triggers`; `files_scanned`.

### `code_review` (Safe Passage, Handoff)

- `pr_template`: `exists`, `path`, `template_paths[]`, `multiple_templates_dir`, `intent_prompts[]`, `change_prompts[]`, and `sections` (`summary`, `testing`, `risk`: first heading hit or `null`).
- `ai_review_tools[]` (CodeRabbit, Reviewpad, Ellipsis configs), `ai_review_workflows[]` (review-named CI workflows with `model_separation`, and `reviewers[]`: each reviewer a step or job-level `uses:` runs, from its action or the model ids and provider keys in its `with`/`env`/`run`, falling back to the whole file when no step names one, comments ignored; any same-model reviewer makes the workflow `"same"` and is its `tool_hint`), and `ai_review_inferred`: `configured`, `model_separation` (`"different"`, `"same"` or `null`), `model_evidence`, `needs_user_confirmation`. Bot-only setups with no repo file are invisible.
- `review_dimensions`: `dimensions[]`, `hits{}` and `sources_scanned[]`.
- `ownership`: `file`, `has_catch_all`, `coverage_percent`, `tracked_files`, `unowned_sample[]`, `owners_files`, `alternatives[]`, and `invalid_lines[]` (`{ line, pattern, reason }`) with `invalid_count`.

### `specs` (Handoff)

- `detected`, `root`, `subdir_count`, `tool` (`liatrio`, `kiro`, `spec-kit`, `openspec`, `generic` or `null`). Files under `root` are excluded from the documentation set.
- `planning_mentions[]` (Check `planning-workflow`, suggestions only): `{ file, line, match, text }`, up to 8 lines that may say where specs live, at most 2 per file, from the briefing, the files it @-imports, CLAUDE.md and every tracked doc, key docs, `.github/` and `docs/` first (not changelogs, the audit outputs, vendored trees or fixtures): plan, spec, design doc, proposal, RFC, ADR, PRD, Jira, Linear, a GitHub issue, an issue or discussion with "before", "first" or "start", the acronym SDD, or the `root` path. Fenced code is skipped. `planning_files_read`: how many docs were read (at most 400); `planning_files_unread`: how many the caps left unread.

### `foundations`

Foundations also gathers `documentation_set` and `doc_classification`, for the dev guides.

- `readme`: `path`, `non_blank_lines`, `headings` (up to 8, `:line text`) and `signals` (`what`, `how`, `next`: the first line showing each, or null) (Check `front-door-readme`).
- `locks`: `manifests[]` (up to 20, unlocked first; `{ path, ecosystem, locked, by }`, where `by` is the lockfile, wrapper or pinned requirements file), `manifest_count` (every tracked manifest), `locked_count`, and `floating[]` (`{ path, line, spec }`) with `floating_count` (`locked-dependencies`).
- `start_commands[]`: the documented start commands of every app (`{ file, line, command, resolves }`), from the same detector as `tight-loops.apps[].run.start_commands` (`smoke-tests`).
- `run_path`: `docs_scanned[]`, `candidates[]` and `best` (`{ path, headings, ranges, step_count, unresolved_count, verify_skipped, steps[] }`, `ranges` each setup section's first and last line; each step `{ line, command, resolved, starts }`, plus `reaches_run`; the path stops at its first start command, or, when `library` is true, its first build or test command) (`clone-to-running`).
- `config`: `samples[]`, `doc_tables[]`, `declared_count`, `code_vars[]` (`{ name, file, line }`; secret-looking names left out), `code_var_count`, `secret_var_count` (the ones left out), `undeclared[]`, `undeclared_count`, `files_scanned` (`declared-configuration`).
- `auth`: `steps[]` (up to 10, ones with no env path first; `{ kind: "login"|"secret-file", tool?, command?, secret_file?, file, line, source: "doc"|"script"|"ci", text, env_path: "inline"|"documented"|null, env: { name, file, line }|null, alternatives[] }`), `step_count`, `login_count`, `secret_file_count`, `unbacked_count`, `secret_vars[]` and `undeclared_secret_vars[]` (`{ name, file, line, declared }`) with `secret_var_count` and `undeclared_secret_count`, `consumer_steps[]` (up to 3; the same shape with `audience: "consumer"`, doc steps in a section that installs the repo's own package, not scored) with `consumer_count`, and `files_scanned` (`env-only-configuration`).
- `ignore`: `gitignore`, `categories` (`env`, `deps`, `build`, `editor`, each with `applies`, `covered` and the `ignored` or `missing` probes), and `committed` (`env`, `deps`, `editor` files already tracked) (`ignore-rules`).
- `workspace`: `toolchain[]` (detected ecosystems), `devcontainer[]`, `nix[]`, `cloud_agent[]`, `setup_scripts[]`, `brewfile`, `version_pins[]` (`reproducible-workspace`).
- `bootstrap`: `entries[]` (up to 8 setup entries that install something; `{ kind, path, line, label, cloud_agent, docker, named_by[], markers[], marker_count, guarded, calls_setup[], installs[], missing[], mac_only }`, `kind` one of `script`, `target`, `devcontainer`, `claude-session-start`, `cursor-install`, `copilot-setup-steps`; `named_by` is `{ file, line }` where a key doc or a config calls it; `markers` is `{ file, line, marker }`, up to 3, an interactive login among them; `guarded` when every marker's file checks for a terminal or CI; `calls_setup` lists, up to 3, the tracked scripts and setup targets it calls that install something (a cloud-agent config counts only with one); `installs` and `missing` are the `required` ecosystems it installs and doesn't, `*` (nix, devbox) covering all; `mac_only` is `{ file, line, text }` (the first brew line, or `Brewfile:1` with `text: null`) when its only installs are brew and it never checks the OS, else null), `required[]` (the inventory ecosystems with a manifest and a package manager: node, python, go, rust, jvm, dotnet, ruby, php, elixir, swift, zig) and `docs_scanned` (`non-interactive-bootstrap`, with `workspace` and `run_path`).
- `services`: `dependencies[]` (`{ service, sources[], stand_in }`), `compose[]` (`{ path, images[], services[] }`), `testcontainers[]`, `orchestrators[]` (Tiltfile, Skaffold), `start_docs[]` and `mock_docs[]` (`{ file, line, text }`) (`local-service-stand-ins`).
- `network`: `files_scanned`, `network_use` (ecosystems detected, a fetch command or a proxy-unaware Node script), `ecosystems[]`, `fetch_commands[]`, `tls_bypasses[]` and `hard_coded[]` (`{ file, line, text, kind }`, up to 10, URL credentials masked) with `tls_bypass_count` and `hard_coded_count`, `ca_overrides[]` (`{ file, line, text, kind, path }`: a CA-file setting or variable whose `path` is outside the repo, up to 10) with `ca_override_count`, `proxy_unaware[]` (`{ file, line, text, kind: fetch|http(s) request, run_by }`: a Node script's first built-in HTTP call, with the `package.json` lifecycle script that runs it or null, up to 10; empty when the repo sets `NODE_USE_ENV_PROXY` or `--use-env-proxy`) with `proxy_unaware_count`, `history_tools[]` (`{ tool, kind: build|release, file, line, text, where: local|ci, fallback, handled_by }`, unhandled first, then those only a docs note covers, up to 10) with `history_tool_count`, `unhandled_count` and `doc_note_only_count`, and what can cover a tool: `ci_full_history[]`, `deepens[]`, `fallbacks[]` and `doc_notes[]` (`{ file, line, text, in_setup }`, `in_setup` when the note sits in `run_path.best`'s setup section). `handled_by` names the cover: `full-history checkout`, `run by <CI file>, full-history checkout`, `fallback on`, `fallback version`, `deepens` or `shallow check` (a deepen or a `--is-shallow-repository` test in the tool's file or in a script or target that runs it), `docs note` (a note that names the tool) or `setup docs note`; the last two score Partial (`restricted-network-ready`).

### `wayfinding`

Apps are the `inventory.projects` roots plus the repo root, which owns every file outside them.

- `contracts` (Check `contracts-in-source`): `apps[]` with an API or database, each `{ dir, api[], db[], api_contracts[], data_contracts[] }` plus counts, and `shared` contracts from apps with neither. Entries read `path (kind)`; a code-first library reads `manifest (dependency)`.
- `docs_refs` (Check `doc-paths-resolve`): `docs[]`, the key docs (README, AGENTS.md, CONTRIBUTING and the first development guide); `checked`, the paths and file links they name; `broken[]` (`{ doc, line, kind, ref }`, `kind` is `path` or `link`, at most 20) and `broken_count`. `tail_matches[]` (`{ doc, line, ref }`, at most 20) and `tail_count`: paths found only as the tail of a longer tracked path, which keep a Pass a `candidate`. `missing_names[]` (`{ doc, line, ref }`, at most 20) and `missing_names_count`: file names without a folder (`config.example.yml`, `.env`, `Makefile`) that match no tracked file or folder outside vendored dirs and aren't gitignored, skipping product names (`Node.js`, `.NET`), method calls (`.then`) and home dotfiles (`.bashrc`); any keep Pass and N/A a `candidate`. Commands are left to Checks `clone-to-running` and `development-guide`. A path resolves when it's tracked as written, relative to the doc, or as the tail of a tracked path outside vendored dirs. URLs, domains and import paths, slugs, placeholders and command outputs are skipped. `scripts/docs-judge-input.mjs <doc>` builds the docs judge's input (Check `docs-match-code`) from the same refs, commands and file names included.
- `no_go_zones` (Check `no-go-zones`): `zones[]` (`{ path, kinds[], files, mentioned, blocked_by[] }`, uncovered first; kinds `generated`, `vendored`, `migrations`, `codeowners`; `blocked_by` names the committed files whose patterns cover the path), `zone_count`, `mentioned_count`, `boundaries_section` (`{ line, heading }` in AGENTS.md, or `null`), `block_files` (the settings and ignore files with edit-blocking patterns) and `coverage[]` (`{ blocked_by, mentioned, kinds, count }`: every zone, past the sample, grouped by what covers it).
- `structure` (Checks `files-under-1000-lines` and `repo-structure-documented`): `apps[]` with `source_files`, `source_lines`, `oversized_count`, `oversized_percent`, `oversized_sample[]` (files over 1,000 lines) and `boundary_tools[]`; plus `boundary_tools[]` (`{ tool, path }`), `generated_excluded` and `tests_excluded`.
- `structure_docs` (Check `repo-structure-documented`): `docs_read`, `docs_skipped` (found but past the cap of 40; the root README and AGENTS.md are read first), `mention_count` and `mentions[]` (`{ file, line, dir }`, up to 10): where the architecture doc, README, AGENTS.md, nested AGENTS.md and folder READMEs name a real top-level or app-level folder: in a path (a file path names its folders) or as a word next to "folder", "directory", "module" or "package", outside code blocks and tree dumps.

### `tight-loops`

- `apps[]`: one entry per app (`inventory.projects` roots minus examples, docs, test suites, .NET test projects, hidden dirs and roots with no source lines; a .NET test project's files count for the app it references or is named after), each with `dir`, `ecosystems`, `source_lines` and:
  - `types[]` (`strict-types`): per typed ecosystem, `checker`, `strict`, `strict_source` (`file:line`), `escape_hatches` (`count`, `lines`, `per_kloc`, `by_marker`, `samples`) and `ci` (CI file and checker, or `null`).
  - `tests` (`one-command-tests`): `test_files` (Check `readable-test-cases`'s naming plus Rust `#[cfg(test)]` and Zig test blocks), `commands[]` (`file`, `line`, `command`, `target`, `recipe`, `via`, `resolves`, `runs_tests`, `stub`, `single_file`) and `single_test_examples[]`.
  - `headless` (`headless-dev-loop`): `commands[]` (`file`, `line`, `command`, `scoped`: it leaves out integration or container suites, and `needs[]`, each `{ kind, text, where, source }`, `kind` `docker`, `service` or `login` (a sign-in, a linked account or a secrets wrapper, from `detectors/logins.mjs`), `source` `recipe`, `docs` or `ci` (a service container CI runs beside a job that runs the command, `text` the service such as `postgres`; a scoped command isn't held to it)), `builds[]` (`{ file, line, command, needs[] }`: the documented build commands that resolve in the app, not also test commands, with `needs[]` of the same shape, `source` `recipe` or `docs` only), `setup[]` (`{ kind: "docker", text, where }`: container libraries the test code imports or a manifest depends on), `env_services[]` (`{ kind: "service", text, service, where }`: test code that reads a service's env var outside a string literal, one per service; scored only with no `setup`, and only as a `candidate`) and `opt_outs[]` (`{ command, where }`: unit or fast test targets that need none of them and the docs don't name).
  - `e2e.suites[]` (`end-to-end-confidence`): `{ kind, path, ci }`; `kind` is `dir`, `playwright`, `cypress`, `webdriverio`, `detox`, `testcontainers`, `failsafe`, `pytest marker`, or an eval suite: `promptfoo`, `eval files`, `evals dir` or `eval framework` (with `tool`). `e2e.skills`: the app's SKILL.md count; `e2e.functions[]`: function manifests.
  - `coverage` (`coverage-floor`): `thresholds[]` (`tool`, `metric`, `value`, `source`, `ci`), lowest first; `collect_configured[]`; `collects_in_ci`.
  - `run` (`hands-on-run-path`): `entry_points[]`, `start_commands[]` (with `resolves`), `install_commands[]`, `auth_docs[]`, `visit_docs[]`, `cli` (the app installs commands, from `[project.scripts]`, `console_scripts`, package.json `bin` or Cargo `[[bin]]`, and declares no server framework), `output_docs[]` (where the docs show one of those commands with its output), `seed_data[]`. Running an installed command by name, or a built binary by path (`./target/release/rg`), is a start command for the app that declares it. Fuzz targets (cargo-fuzz crates) aren't commands, and a line with a `<PLACEHOLDER>` isn't a run.
- `apps_total`, `apps_without_source[]`, `truncated` (over 50 apps), `ci_files[]` and `docs_scanned`.

### `safe-passage`

- `secrets`: `committed_files[]` (`{ path, kind, keys?, line?, in_test_path }`, kinds `env`, `private-key`, `ssh-key`, `keystore`, `credentials-json`, `npmrc-token`), `token_hits[]` (`{ path, line, type, in_test_path }`, capped at 20) and `token_hit_count`, `tracked_env_files[]` (no credential values), `env_templates[]`, `env_ignored` (`{ ignored, source }` from the root `.gitignore`) and `managers[]` (`{ name, path, line }`). Values are never recorded; `keys` are variable names.
- `dependency_updates`: `bots[]` (`{ tool, path, ecosystems[], other_ecosystems[], grouping }`), `required_ecosystems[]` (manifest-detected and updatable), `ecosystems[]` (`{ name, required, bots[], waiting_days }`), `waiting_periods[]` (`{ tool, path, line, days, ecosystems[] }`; a uv timestamp has `days: null` and `fixed_cutoff`; a Dependabot entry with no `cooldown` has its default `days: 3` and `default: true`) and `grouping`.
- `workflows`: `count` and `files[]` per GitHub Actions workflow: `permissions` (`top-level`, `all-jobs`, `some-jobs` or `none`), `jobs_without_permissions[]`, `write_all_lines[]`, `third_party_actions`, `unpinned[]` (`{ line, uses }`) with `unpinned_count`, `pull_request_target` and `pr_head_checkout_lines[]`.
- `sandbox`: `claude[]` per `.claude/settings*.json` (`sandbox_enabled`, `allowed_domains`, `webfetch_domain_rules`, `secret_deny_rules[]` (deny rules and `sandbox.filesystem.denyRead` paths), `default_mode`), `codex` (`sandbox_mode`, `network_access`), `gemini` (`sandbox`), `devcontainer` (`configs[]`, `firewall[]`) and `docs` (`sandbox`, `network`, `credentials` doc lines).
- `sensitive_data`: `app_count` (every project root, uncapped), `apps[]` for roots with any signal (`{ dir, personal_data[], redaction[], synthetic_data[] }`) and repo-wide `written_rules[]` doc lines.
- `scan`: `files_scanned`, `bytes_scanned` and `truncated`. Tracked text files up to 512 KB are read, 64 MB in total; vendored dirs, lockfiles, binaries and the skill's own files are skipped.

### `handoff`

- `issue_templates`: `templates[]` (`{ path, format: "markdown"|"form", criteria: { line, text } | null }`) and `with_criteria`.
- `observability`: `apps[]` (`{ dir, frameworks[], structured_logs[], telemetry[], health[] }`, each hit `{ name, path }`), `non_app_projects`, and `repo_health[]` (Dockerfile/compose healthchecks, Kubernetes probes). Apps come from an interim server-framework detector (`detectServerFrameworks`).
- `deployable`: `deployable` and `signals` (`deploy_workflows`, `containers`, `kubernetes`, `iac`, `platform`, `server_apps`). Checks `reversible-releases` and `incident-playbooks` are N/A when `deployable` is false.
- `reversibility`: `feature_flags[]`, `staged_rollout[]` (`{ name, path }`) and `rollback_docs[]` (`{ path, line, text }`).
- `release`: `default_branch` (from `origin/HEAD`, or `null`), `pipelines[]` (`{ path, triggers: ["tag"|"release"|"push-default"], step }`) and `notes_tools[]` (`{ tool, path, in_ci }`).
- `incident`: `alerts[]` (`{ name, path }`) and `procedures[]` (`{ path, line?, text?, source: "file"|"heading"|"link" }`).

### `momentum`

- `agent_commits`: non-merge commits in the `window_days` (90) before `latest_commit_iso`, from `window_start_iso`. `commits_in_window` and `bot_commits_excluded` (Dependabot, Renovate, `github-actions[bot]`), `agent_commits_in_window`, `agent_share_percent`, `by_agent`, `sample[]`, `truncated` (5000-commit cap) and `older_agent_commit` (only when the window has none).
- `ci_agents[]`: `{ agent, path }` for CI configs that run a coding agent, plus `copilot-setup-steps.yml`.
- `briefing_checks[]`: `{ kind: "link"|"command"|"audit", tool, source: "ci"|"hook", path, covers_briefing }`.
- `loop_speed`: `caching[]`, `timing[]` and `flaky[]` (each `{ signal, path }`, up to 5), and `junit_output[]` (not scored).
- `code_health`: `platforms[]` (`{ name, path, scope }`; a hosted app from `online.hosted_checks` has `path: null`, `scope: "."` and `hosted: { checks, seen_on }`), `analyzers[]` (`{ name, areas, ecosystem, source, path, scope, on_pr }`) and `apps[]` (`{ dir, ecosystems, areas, areas_on_pr }`) over complexity, duplication, unused code and unused deps.
- `test_overlap` (`test-overlap`, repo-wide; built in `lib/tight-loops.mjs`, which reads targets, CI and docs the same way): `test_files` (inline Rust and Zig test blocks included); `commands[]` (`{ kind, file, line, command, target, tools[], docs[] }`, `kind` `target`, `plugin`, `ci` or `docs`; `tools` the per-test coverage or mutation tools its recipe or line runs, empty for a target only named for overlap; `docs` the doc lines that name it), those that run a known tool and are documented first; `configured[]` (`{ tool, eco, file, line, text }`: a dependency, config file or config key); `docs[]` (`{ file, line, text }`) and `docs_scanned`. Up to 10 of each; the tools are listed in `lib/detectors/test-overlap.mjs`.
- `error_tracking`: `apps[]` (`{ dir, entry_point, trackers[] }`; `entry_point: null` is a library) and repo-wide `integrations[]` (`{ kind: "terraform"|"workflow"|"docs", path }`).
- `readiness_runs`: `runs[]` (`{ path, events, recurring }`) for CI configs that run this audit, and `results[]` (`{ path, versions }`) for tracked `docs/ai-native-audit*.json`.
