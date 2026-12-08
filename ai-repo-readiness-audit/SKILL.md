---
name: ai-repo-readiness-audit
description: Audit a git repository for AI-native readiness against the Liatrio AI Native Repo Checklist, organized as the six ARM phases (Foundations, Wayfinding, Tight Loops, Safe Passage, Handoff, Momentum). Triggers on "audit this repo", "AI readiness audit", "AI native audit", "is this repo agent-ready", or any request to evaluate a repo's agent setup (AGENTS.md / CLAUDE.md and long-form docs, skill packages, MCP config, pre-commit / CI guardrails, SAST / SCA / secrets scanning / dependency audit, code review practices, planning workflow, build and setup path, tests and coverage, secrets / update bots / workflow permissions / agent sandboxing, releases and observability, agent contributions). Writes docs/ai-native-audit.json and renders docs/ai-native-audit.html.
metadata:
  version: "1.1.101"
---

# AI Readiness Audit

Evaluate the current git repository against the AI Native Repo Checklist, one section per ARM phase. Writes findings to `docs/ai-native-audit.json` and renders `docs/ai-native-audit.html`.

## When to use

Activate when the user asks to:

- audit the repo for AI-native / agent-ready readiness
- check whether `AGENTS.md` / `CLAUDE.md` and the long-form docs are set up correctly
- check MCP server scoping, documentation and context overhead
- check deterministic guardrails (pre-commit hooks, CI checks, agent tool hooks)
- check CI/CD security gates (SAST, SCA, secrets scanning, dependency audit)
- check code review practices (PR templates, AI review, human ownership, fresh-context review)
- check the planning workflow (whether the team writes specs that document what to build, and where they live)
- check whether a fresh clone builds and runs (README, lockfiles, setup path, env config, ignore rules, workspace, prompt-free setup, local services)
- check wayfinding (API/data contracts, doc paths that resolve, no-go zones, file size and module boundaries)
- check tight feedback loops (strict types, one-command tests, e2e suites, coverage floor, run path)
- check Safe Passage (committed secrets, update bot cooldowns, workflow token permissions and action pinning, agent sandboxing, sensitive data)
- check handoff (issue templates, observability, reversible and pipeline-driven releases, incident playbooks)
- check whether agents actually work the repo and it keeps improving (ARM Momentum)
- score the repo against the Liatrio AI Native checklist

Do **not** activate for unrelated code review, security review, or general doc generation.

## Scope (v9)

Sections 1–6, one per ARM phase in journey order: Foundations, Wayfinding, Tight Loops, Safe Passage, Handoff and Momentum. Each check has a stable `id` (kebab-case, listed in `scripts/lib/checks.json`) that the facts, the worklist, the changes file and config `skips` use; the report numbers checks by their order and never shows IDs. The checklist's optional Agentic Workflows section is not yet implemented; if the user asks for a fuller audit, complete the others and note that it is not covered.

## Process

The bundled script (`scripts/audit.mjs`) gathers facts and scores most checks itself (a few only once the pre-flight answers are in, and some only with `--online`); each verdict's `confidence` says whether it is `final` or a `candidate` for you to confirm. You confirm, override where justified, and judge the rest. Do not delegate any of this to sub-agents.

If the user asks for a script-only or CI report with no judgment, run `node <skill-dir>/scripts/deterministic-report.mjs` with the same flags instead of Steps 3–5. It writes `docs/ai-native-audit.deterministic.{json,html}` from `final` verdicts only (see `references/verdicts.md`); end with Step 6 on that JSON.

### Step 1 — Run the facts script

From anywhere inside the target repo (the script finds the root via `git rev-parse`):

`node <skill-dir>/scripts/audit.mjs --save`

`<skill-dir>` is wherever the skill is installed, e.g. `.claude/skills/ai-repo-readiness-audit/` or `~/.claude/skills/ai-repo-readiness-audit/`. `--save` writes the facts JSON to `.ai-readiness/facts.json` at the repo root and prints its path; read the facts from there. The folder ignores itself (its own `.gitignore` holds `*`), so nothing in it shows as a change, and the audit never scores it. `--save <file>` writes elsewhere instead, e.g. if the repo commits files in `.ai-readiness/`. Write every command with the literal skill path: no shell variables, `$(...)`, `cd` or `&&` chains, which each stop for a permission prompt.

**Exit codes:**

- `0` — facts written to the file whose path it printed (to stdout as JSON without `--save`).
- `2` — not inside a git repository. Stop and tell the user.
- `3` — `git` is not installed or not on PATH. Stop and tell the user to install git.
- `5` — the repo config can't be parsed. Show the user the stderr message and stop until they fix the file.
- `7` — `--save` couldn't or wouldn't write the facts file (stderr says why). Rerun with `--save <file>` naming a file git ignores or one outside the repo.

**Repo config.** The script reads the optional `.ai-readiness.jsonc` at the repo root (or `--config <path>`): pre-flight answers, extra detector `paths`, and `skips` (checks the team set aside, each with a reason). Only the Step 2b rerun's `--save-config` writes it. Relay every `config.warnings` entry (invalid values were ignored; the run continues). If the scan clearly misreads the repo (e.g. docs in an odd place), mention the config as an option. Key reference: `references/config.md`.

If `scripts/audit.mjs` is missing (older install), perform the checks by hand with `Bash` and `Read`.

**Facts JSON orientation.** The full key reference is in `references/verdicts.md`; load it when a rubric points at a key you need to interpret.

- `answers` — pre-flight answers merged per key, flag > config (`null` when neither gives one); `answer_sources` names each one's origin: `"flag"`, `"config"` or `null`; `answer_discrepancies` lists supplied answers the scan contradicts.
- `config` — the loaded repo config: `path`, `found`, `answers`, `paths`, `skips` and `warnings`; `config_applied` is what it changed this run (`null` if nothing), with in-scope skips in `skips_applied`.
- `inventory` — stack-agnostic facts: languages and ecosystems, task runners, linter configs, harness files (`suggested_harnesses`), project roots and workspaces (`suggested_monorepo`).
- `agents_md`, `claude_md`, `agents_md_references`, `agents_md_hygiene`, `agents_md_signals` — AGENTS.md / CLAUDE.md state, references, code blocks and placeholders, and content signals.
- `briefing` — the instruction file the briefing checks read (`file`, `state`, `reason`), the root setup Check `agents-md-only-instruction-file` scores, and the harnesses it used (answered, or from the repo's config).
- `documentation_set`, `doc_classification`, `doc_signals`, `lint_conventions` — the long-form doc set, architecture / dev-guide signals, and linter naming / import rules.
- `skill_packages`, `skills_directory` — skill packages (Wayfinding).
- `mcp` — MCP servers, agent configs and tool vetting (Wayfinding, Safe Passage).
- `guardrails` — pre-commit, CI workflows, agent hooks, tests, coverage matrix, lint suppressions (Foundations, Tight Loops).
- `security_gates`, `ci_access` — CI triggers, security scanners, required-check signals, timeouts, and how docs let agents read and trigger CI (Tight Loops, Safe Passage).
- `code_review` — PR templates, AI review inference, review dimensions, code ownership (Safe Passage, Handoff).
- `specs` — spec directory and tool, `planning_mentions` (lines in the briefing and docs that may say where specs live), `planning_files_read` and `planning_files_unread` (Handoff).
- `foundations` — README size, lockfiles, setup path, env vars vs samples, ignore probes, workspace files, setup entries and their prompts, service stand-ins.
- `wayfinding` — per-app contracts, paths the key docs name (`docs_refs`), no-go zones, file sizes and module-boundary rules.
- `tight-loops` — per app: type strictness and escape hatches, documented test commands, e2e suites, coverage thresholds, run-path signals.
- `safe-passage` — committed secrets and secrets managers, update bots and waiting periods, workflow permissions and pinning, agent sandbox settings, per-app sensitive-data signals.
- `handoff` — issue templates, per-app observability, the deployable-repo signals, reversibility, release pipelines and notes, alerts and incident procedures.
- `momentum` — agent commits and CI agents, briefing checks, loop speed, code health and error tracking per app, audit re-runs.
- `git_history` — whether the clone is shallow and, if so, the checks whose history it cuts off, `deepen_command` and a `warning` to relay.
- `repo_first_commit_iso`, `repo_identity`, `target_commit`, `engine_commit`, `host_platform`, `generated_at` — run metadata (`target_commit` is the audited repo HEAD SHA; `engine_commit` is the SHA of the tree containing `scripts/audit.mjs`).
- `verdicts` — per-check `{ status, evidence, remediation, confidence, inputs }`, plus `skip: { reason }` when the config skips it.

### Step 2 — Pre-flight

**First, decide whether anyone can answer.** Run unattended when any of these holds: the request says so (unattended, headless, non-interactive, no questions, CI); in Claude Code, `AskUserQuestion` isn't among your tools (print mode: `claude -p` or the SDK); or the facts' `unattended` is set (`audit.mjs` saw `--unattended`, `AI_READINESS_UNATTENDED=1` or a truthy `CI`). So `claude -p "run the AI readiness audit"` runs unattended as is, and `AI_READINESS_UNATTENDED=1` forces it in any harness. Otherwise ask the questions below; a plain-text prompt is only for an interactive chat, where a user turn will come.

Unattended, ask nothing in this step, Step 2b or Step 6. Work out each answer the config leaves open from the repo and any host you can reach: `inventory.harness_files` and the harness you run in, `inventory.projects` and workspace manifests, CI workflows and review bots (`code_review.ai_review_inferred`), `specs.planning_mentions` and a read-only issue list, error-tracker config, and the host itself: when `online.cli.found` is true, rerun Step 1 with `--online` first and work from that output. Pass what you find as flags with `--unattended` in Step 2b, keeping `--online` when you used it, e.g. `node <skill-dir>/scripts/audit.mjs --save --unattended --online --harnesses claude-code --monorepo no`. Leave out any answer you still can't find: never assume one, and skip the defaults in questions 3, 4 and 6. The script then scores every check that needs it N/A, with evidence starting `Unverified:` that names the answer and what the scan looked at. Nothing is saved to `.ai-readiness.jsonc`, since nobody confirmed the answers; the summary lists them as inferred or not found. List `answer_discrepancies` in the final message instead of raising them. Then go on through Steps 3–6 without stopping.

1. Confirm the script reported `git_repo: true`. Create `docs/` at the repo root if missing; overwrite any existing `docs/ai-native-audit.json` / `.html`.
2. **Documentation set.** The script builds it, excluding README.md, AGENTS.md, CLAUDE.md, the audit outputs, files under `specs.root` when `specs.detected`, skill-package files and generated files (changelogs, licenses). Record the `documentation_set.discovery` paths in the summary narrative, plus counts of excluded spec and skill-package files when non-zero. An empty set is fine; Checks `development-guide`, `architecture-docs-referenced`, `long-form-docs`, `architecture-doc` and `doc-files-under-500-lines` fail for absence.

**Look before you ask.** Settle what changes the facts first, then build the questions from the facts that result, and ask only what they leave open. No question in this step may depend on a choice made later.

**Online read and shallow clone, first.** Ask these two, when they apply, in one prompt before any other question:

- **Online read.** When the facts' `online.cli.found` is true (the script found the host's own CLI, `gh`, `glab` or `az`, on PATH without running it), ask whether the audit may read the host with `--online`. It calls the host API, read-only: branch protection, which makes Checks `required-ci-checks` and `human-review` `final`; GitHub secret scanning (Check `secrets-scanning`); CI runs for Check `agents-read-ci`; your push access for Check `agents-trigger-ci` (it never starts a run); and on GitHub recent CI run times (Check `fast-ci`), hosted PR check apps such as SonarQube Cloud (Check `code-health-watched`) and the reusable workflows CI calls from other repos (`uses: owner/repo/.github/workflows/x.yml@ref`). Otherwise don't ask, and don't probe PATH yourself. Don't test the sign-in first (an `auth status` can fail where the reads work): the read decides, and when it can't read the host, `online.status` and `online.reason` say why and questions 9 and 10 stay.
- **Shallow clone.** When `git_history.shallow` is true, show `git_history.warning` and offer to run `git_history.deepen_command` (`git fetch --depth=500`, never `--unshallow`) before scoring. Run it only when the user allows; it changes only `.git`. If they decline or the fetch fails, go on: those checks stay `candidate` and their evidence says the history is cut off.

If the user allowed either, rerun Step 1 after the fetch, adding `--online` only if they allowed the online read (`node <skill-dir>/scripts/audit.mjs --save --online`; plain `node <skill-dir>/scripts/audit.mjs --save` when only the fetch was allowed), with the same `--save <file>` if Step 1 needed one, and build the questions below from that output. When the online read was allowed, keep `--online` on every later run, including Step 2b; when it was declined, never add it.

**The questions.** Ask the questions below **once**, prefilled from the facts. Skip a question when its `answer_sources.<key>` (in brackets below) is non-null: the config or a flag already answered it. Treat follow-ups the same way, so a set `ai_review` still asks any follow-up whose key is null. Each question names what to look at first. When that finds the answer, show it as the default to confirm, with where you found it, rather than asking the question cold; when it settles the answer outright, the question says to skip it. Batch them into as few `AskUserQuestion` calls as they fit (or a plain prompt in an interactive chat whose harness lacks it), harnesses and monorepo first, with each suggestion as the default option; follow-ups that hang on an answer come after it. In the first of these prompts, say in one line that the answers will be saved to `.ai-readiness.jsonc` so later runs skip them, and that "don't save" keeps them for this run only.

**Answer cross-checks.** Each `answer_discrepancies` entry replaces a skipped question rather than adding one. Before scoring, read the files its `found` cites to see which side is right, then raise it in one line: the answer, what the scan found, and your recommendation. Score with the answer the user confirms. If the config value is wrong, offer to fix it and rerun (Step 2b); if they decline, start the affected evidence with `Override:`. Raise each entry once, not again after the rerun.

3. **Target harnesses** [`harnesses`] (multi-select, at least one). Looks first at `inventory.harness_files.suggested_harnesses` and prefills from it, but always ask: a repo can support harnesses that leave no files. Accepted values: `claude-code`, `cursor`, `windsurf`, `aider`, `codex`, `copilot`, `gemini`, `other` (any AGENTS.md-compliant agent). If the suggestion is empty or the user is unsure, default to `claude-code,other` and note the default in the summary. The AGENTS.md standard is harness-agnostic; only Check `agents-md-only-instruction-file` (when CLAUDE.md is the only instruction file), which file the briefing checks read, and Checks `long-form-doc-references`, `skills-in-every-harness`, `mcp-server-docs`, `destructive-action-guardrails`, `no-go-zones`, `agent-tool-hooks`, `mcp-on-demand`, `mcp-scoped` and `agent-sandbox` depend on this answer.
4. **Monorepo** [`monorepo`]. Looks first at `inventory.projects` and the workspace manifests: show `inventory.projects.suggested_monorepo` with its `suggested_monorepo_reason`, and the `workspaces[].members` globs when present, as the default to confirm or override. The suggestion skips `example(s)/`, `sample(s)/` and `demo(s)/` dirs and treats a single root `.sln` as one solution, so check it against the repo's own description. On `Yes`, ask where packages live and at what level each should own an `AGENTS.md` (e.g. `packages/*`, `apps/*,libs/*`, `services/*`), prefilled from the `workspaces[].members` globs, and capture the globs. If unsure, default to `no`.
5. **Non-standard CI locations.** Looks first at `guardrails.ci_workflows.discovery_counts` (CI configs found by canonical path, filename pattern and content sniffing). Skip this when discovery already found non-canonical entries and the layout looks complete, or when the providers found match the stack. Ask only when, say, only GitHub Actions was found and the stack suggests another provider (e.g. a .NET project likely on Azure Pipelines): whether CI configs live elsewhere. If the user names paths, offer to add them to `paths.ci` in `.ai-readiness.jsonc` and rerun (Step 2b) so the detectors score them; hand-score from those paths, citing them in Evidence, only if they decline.
6. **AI code review** [`ai_review`, `ai_review_model`]. Looks first at `code_review.ai_review_inferred`.
   - `needs_user_confirmation: false` — do not ask. Use `configured` for Check `ai-code-review` and `model_separation` for Check `independent-ai-review`, citing `model_evidence`.
   - `needs_user_confirmation: true` — ask "Is automated AI code review configured on pull requests?" (`Yes` / `Partially` / `No`). On `Yes` or `Partially`, follow up: "Does the review run in a different model or fresh context from the development agent?" (`Yes — different model` / `Yes — fresh context` / `No — same agent and session` / `Unsure`). The user's answer wins over file evidence. If they decline, default to `No`.
7. **Specs** [`planning_workflow`] (Checks `planning-workflow` and `issue-acceptance-criteria`). Looks first at `specs.planning_mentions` and, when the online read was allowed, a read-only issue list on the host (`gh issue list` / `glab issue list`) for an issue that documents what to build. When either finds a place, ask one question to confirm it as the default: "Do you write specs that clearly document what you want built, in <place> (e.g. <issue>)?" (`Yes` / `Somewhere else` / `No`). Otherwise ask: "Do you create specs that clearly document what you want built?" (`Yes` / `No`), and if yes: "Where do those specs live?" (`GitHub issues` / `GitLab issues` / `Jira` / `Linear` / `Other`). Committed spec files don't count, whatever the answer. GitHub or GitLab issues: cite the issue found, or look now (read-only) if you haven't; none found: change Check `planning-workflow` to Partial; can't reach the host: keep the Pass on the answer and say so. Jira, Linear or other: Check `planning-workflow` Passes on the answer, with no remote look, and Check `issue-acceptance-criteria` is N/A. `No`: Check `planning-workflow` Fails. Pass it as `github-issues`, `gitlab-issues`, `jira`, `linear`, a short place, or `no`.
8. **Error tickets** [`error_tickets`] (Check `errors-become-work`). Looks first at the tracker config the scan read (`momentum.error_tracking`: each app's `trackers`, and `integrations`). Skip this unless an app in `momentum.error_tracking.apps` has `entry_point` and `trackers` but `integrations` is empty. Then, when the online read was allowed, look read-only in the host's issue list for issues the tracker opened (its bot as author, or its label); if you find one, offer `Yes` as the default and cite it. Ask: "Do production errors from <trackers> open tickets automatically (e.g. a Sentry alert rule to Jira or GitHub Issues)?" (`Yes` / `Some apps` / `No`). `Yes` makes tracked apps Pass; cite the answer in Check `errors-become-work`'s evidence.
9. **Required checks** [`required_checks`] (Check `required-ci-checks`). Looks first at `--online` branch protection and `.github/settings.yml`. Skip this unless Check `required-ci-checks`'s evidence still starts "Unverified:" in the facts you built the questions from: the online read was declined or not offered, or it couldn't read the host. Then ask: "Does branch protection on the default branch require every CI check to pass before merge?" (`Yes` / `No`). Score Check `required-ci-checks` Pass or Fail from the answer, citing it. If the user doesn't know or you can't ask, keep the "Unverified" N/A.
10. **Secret scanning** [`secret_scanning`] (Check `secrets-scanning`). Looks first at scanners in CI and pre-commit, and `--online`'s read of GitHub secret scanning. Skip this unless Check `secrets-scanning`'s evidence still starts "Unverified:" in those facts: the online read was declined, couldn't read the host, or the host isn't GitHub. Then ask: "Does the host scan pushes for secrets (e.g. GitHub secret scanning)? With push protection?" (`Yes, with push protection` / `Yes, scanning only` / `No`). Score Check `secrets-scanning` from the answer, citing it. If the user doesn't know or you can't ask, keep the "Unverified" N/A.
11. **Code health platform** [`code_health`] (Check `code-health-watched`). Looks first at `momentum.code_health.platforms`: a platform config in the repo or, when the online read was allowed, a hosted code health app in the host's checks API. Skip this unless `platforms` is empty and an app in `momentum.code_health.apps` has fewer than two `areas_on_pr`. Then ask: "Does a code health platform set up in the host app (e.g. SonarQube Cloud Automatic Analysis, Codacy) check complexity and duplication on pull requests?" (`Yes, every app` / `Some apps or PRs` / `No`). Pass it as `yes`, `partially` or `no`; the script cites it. If the user doesn't know or you can't ask, leave it out: the scan's verdict stands.

**Save the answers.** Every answer the user gives is saved to `.ai-readiness.jsonc` by default, so a teammate can rerun and remediate without answering again. Don't ask whether to save. The Step 2b rerun does the write with `--save-config`: it creates the file from the `--init-config` template when it's missing, keeps its comments, fills only missing, `null` or `[]` answers, never changes a value the user set, and never touches `paths` or `skips` (those are the team's call). If the user said "don't save", pass `--no-save-config` instead and write nothing. Add a skip only when the user asks to set a check aside: edit `skips` yourself, key it by the check's `id` and use their reason (`references/config.md`).

### Step 2b — Rerun with the answers

Skip this rerun when no question was asked after the last run and nothing was inferred: that output is the scoring run. Otherwise rerun and score from it, passing each answer the user gave as its flag and none already in the config:

`node <skill-dir>/scripts/audit.mjs --save --save-config --harnesses <list> --monorepo <no|globs>`

If Step 1 needed `--save <file>`, give the same file here. Example: `--harnesses claude-code,cursor --monorepo no`, or `--monorepo "packages/*,apps/*"`. This turns the harness- and monorepo-gated verdicts (`long-form-doc-references`, `nested-agents-md`, `skills-in-every-harness`, `mcp-on-demand`, `agents-md-only-instruction-file`, and the briefing checks when the briefing depends on harnesses) `final` and scores `agent-tool-hooks`, `mcp-on-demand`, `mcp-scoped` and `agent-sandbox` per harness. The other answers take `--ai-review`, `--ai-review-model`, `--planning-workflow`, `--error-tickets`, `--code-health`, `--required-checks` and `--secret-scanning`, with the config's value spellings (`references/config.md`). Flag details: `references/verdicts.md`. Add `--online` whenever Step 2 used it (the user allowed it, or an unattended run used the host's CLI), so the scoring run keeps the host facts; never ask about it here, since the questions were built from its output. If the user keeps local clones of the shared repos whose reusable workflows CI calls, add `--remote-workflows <dir>` so they're read without `--online`.

Unless unattended, tell the user in one line what `config_save` says: the keys in `saved` and the `path` (or that it was already up to date, or, when `refused`, that it wasn't saved because the config is a symlink), and that they can delete the file or say "don't save". If they then say it, set those keys back to `null` (delete the file if `created`) and rerun with `--no-save-config` instead.

### Step 3 — Score the checks

Work through these commands in order, each written with the literal skill path. Besides them, only read the files a rubric points you at (Read or Grep, or `jq` for one facts key); don't list the skill's files or dump the facts. Load `references/checks.md` only to read one `final` check's rubric before overriding it.

1. `node <skill-dir>/scripts/worklist.mjs <facts-path>` — every `final` verdict on one line, then each open check with its script verdict and its rubric.
2. When Wayfinding is in scope, the docs judge (Check `docs-match-code`): load `references/docs-judge.md`, run `node <skill-dir>/scripts/docs-judge-input.mjs <doc>` for every doc in `wayfinding.docs_refs.docs` (fresh ones included), and score Check `docs-match-code` from its high- and medium-confidence findings.
3. Write the changes file and run `write-audit.mjs` (Step 4).

**Status rubric:**

- `Pass` — fully satisfies the item, verified by evidence.
- `Partial` — present but with a defect (e.g. a `CLAUDE.md` that only imports `AGENTS.md`, which AGENTS.md alone now does).
- `Fail` — absent or materially broken.
- `N/A` — does not apply (e.g. monorepo checks in a single-package repo). Justify in Evidence.

Score in three tiers:

1. **`final` verdicts** — keep them. Scan the one-line list once for a verdict the repo plainly contradicts (e.g. "No test files" when `test/` holds tests). Override only with such a concrete fact, or a user answer the script can't see (org-level CODEOWNERS, host-side secret scanning, the planning answer); start the evidence with `Override: <reason>`.
2. **`candidate` verdicts** — open the cited lines. If they say what the evidence says and the rubric's Confirm step holds, keep the verdict and move on; write nothing for it. Change it only when they don't, and never start a candidate's evidence with `Override:`. Evidence starting "Incomplete:" means CI calls a reusable workflow in another repo the script couldn't read: follow `references/checks.md` for it.
3. **Checks with no verdict** — always `coding-standards`, `docs-match-code` and `skills-cover-org-knowledge`, and `monorepo-skill-scoping` unless `--unattended` left it N/A. Also: `human-review` unless `--online` got an answer from the host; `ai-code-review` and `independent-ai-review` while the `ai_review` answers are unset; and any check the script left unscored because its inputs were `null`. Judge them with the rubric.

**Skips.** Score a check in `config_applied.skips_applied` like any other; Step 4 copies its `skip`. Never add a skip the user didn't ask for.

### Step 4 — Write the audit JSON

Write one changes file next to the facts file (`.ai-readiness/changes.json`), holding only your decisions: every check with no verdict, each candidate you change, each override, and the narrative. Every check you leave out keeps the script's verdict.

```json
{
  "model": "<your model ID>",
  "narrative": "<One paragraph (≤ 4 sentences) naming where there is most room for improvement (never \"worst\") and the single highest-leverage next step.>",
  "checks": {
    "coding-standards": ["Pass", "<concrete evidence: file:line, JSON field>", null],
    "agent-sandbox": ["Fail", "<evidence>", "<one-sentence remediation>"]
  }
}
```

Key each entry by the check's `id` (from the worklist or `verdicts`), never its number. `model` is the ID of the model you are running as, exactly as your harness gives it, so reports scored by different models can be told apart; leave it out only if you don't know it. Each entry is `[status, evidence, remediation]`. Remediation is `null` on Pass and N/A (a recommended check's N/A keeps its suggestion, e.g. Check `domain-glossary`). Keep evidence and remediation under 200 characters; quote the JSON field name when citing the facts. In evidence, remediation and the narrative, name another check by its title, never its ID or number: the report shows titles only. Then run:

`node <skill-dir>/scripts/write-audit.mjs <facts-path> <changes-path>`

It writes `docs/ai-native-audit.json` with titles, sections, ARM criteria, skips, scope, counts, the `run` block (model and scoring time), and explain fields (`method`, `why`, `checked`, `found`, `verdict_why`) for the HTML report. Exit `2` lists what to fix in the changes file (e.g. an unscored check, or `answers.ai_review` to add as `"answers": { … }` with `yes`, `partially` or `no`; one `--unattended` didn't find needs nothing while its checks are N/A); fix it and rerun. Never write the audit JSON yourself.

### Step 5 — Render the HTML report

```bash
node <skill-dir>/scripts/render-report.mjs docs/ai-native-audit.json docs/ai-native-audit.html
```

The renderer writes a self-contained HTML file grouping checks by ARM phase and criterion, with a score summary and phase overview, and exits `0` on success. If it is missing (older install), skip this step and tell the user to open the JSON directly or upgrade the skill.

### Step 5b — Size actionable findings

Skip this step for a deterministic report. Otherwise load `references/effort.md` (rubric, matrix, override rule, changes-file shape) and size every Fail/Partial check that has a remediation and no `skip`:

1. Read `docs/ai-native-audit.json` and list those checks. Don't re-score them.
2. For each, choose `scope`, `friction` and a `why` from **this repo's** evidence and facts, not a generic guess. Leave out `band` and `size`; give them only to override the matrix, with `why` starting `Override: <reason>`.
3. Write `{ "effort": { "<check-id>": { "scope", "friction", "why" } } }` next to the facts file (`.ai-readiness/effort.json`), keyed by each check's `id`.
4. Run `node <skill-dir>/scripts/apply-effort.mjs docs/ai-native-audit.json <effort-path>`. Exit `2` lists the bad entries (including unknown IDs and number keys); fix the changes file and rerun. Relay any stderr warning (e.g. a gated check left unsized) in the summary. Entries omitted from the changes file keep any existing `effort`.
5. Rerun the Step 5 render so Fix next ranks by size.

### Step 6 — After writing the report

When someone can interact with the report (a local desktop session), start the localhost server so they can mark checks as doesn't-apply with a reason (writes `skip` on the sibling JSON). Run it in the background and do not wait on it:

```bash
node <skill-dir>/scripts/serve-report.mjs docs/ai-native-audit.json
```

It binds `127.0.0.1` only, opens the browser, and keeps serving until stopped. The HTML file alone stays read-only when shared or opened as a file — skip controls appear only through this server. Where no one would see it (CI, SSH, a container, a cloud session, or `--unattended`), skip serving and open `docs/ai-native-audit.html` the usual way (`open` / `xdg-open` / `start` / `wslview`) or just leave the path. Then run:

`node <skill-dir>/scripts/summary.mjs docs/ai-native-audit.json [--opened]`

Pass `--opened` only if the report opened (served or file); otherwise the summary says to open it, above its path. Your final message is that summary (score, phases, report path), all of it, in a `text` code block: tool output isn't shown to the user, and harnesses hide text written before a tool call or question widget. Its config line says whether the answers were saved, already up to date, or not saved because the user opted out. Add at most a line for anything the user must act on (e.g. `config.warnings`). Apart from that saved config, never say the audit fixed, added or changed anything in the repo, here or in `summary.narrative`.

Unattended, end with the code block and no menu. Otherwise end that message, in prose under the code block and with no question widget, with "What would you like to work on next? Reply with a number." and these options, numbered in this order:

- Open the report (only when it didn't open)
- Get the top 3 things to fix
- Done for now

On the top 3 (or whenever the user asks for the top fixes), run `summary.mjs docs/ai-native-audit.json --top` and relay its list, the report's Fix next picks; on "Open the report", serve it with `serve-report.mjs` when possible or open/give the HTML path; on Done, stop.

## Rules

- Do not modify any file other than `docs/ai-native-audit.json` and `docs/ai-native-audit.html` (and create `docs/` if needed), except `.ai-readiness.jsonc`, which Step 2b's `--save-config` fills with the pre-flight answers unless the user said "don't save" or the run is `--unattended`, and the self-ignored `.ai-readiness/` folder that holds the facts, changes and effort files. The Step 2 deepen of a shallow clone touches only `.git`, and only when the user allows it.
- Raise every `answer_discrepancies` entry with the user before scoring (unattended, list them in the final message); never change a config answer without their consent.
- Do not auto-fix findings. The audit reports; the user decides what to fix and when.
- Do not delegate the audit to sub-agents.
- Do not invent evidence. If a check can't be evaluated (e.g. an unreadable file), mark `Partial` and explain.
- Keep `final` verdicts; confirm `candidate` verdicts against the cited files. Never silently change a `final` verdict; mark it with `Override:`. Never add or drop a `skip`.

## Reference

The canonical Liatrio AI Native Repo Checklist ships as [`references/checklist.md`](./references/checklist.md). The checks in `references/checks.md` operationalize its six phase sections; if they drift, the checklist wins. Load it when you need the source-of-truth wording, an anti-pattern's meaning, or how the optional Agentic Workflows section is framed.
