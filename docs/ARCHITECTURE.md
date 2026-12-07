# Architecture

## Overview

This repo is a **skill package registry** — a collection of installable Claude Code skills for auditing and improving AI-native readiness of git repositories.

## Skill packages

Each top-level directory with a `SKILL.md` is one independently installable skill package:

| Package | Purpose |
| --- | --- |
| `ai-repo-readiness-audit/` | Audits a repo against the Liatrio AI Native Repo Checklist, one section per ARM phase (Sections 1–6) |

Skills are installed to `~/.agents/skills/<name>/` and symlinked from `~/.claude/skills/<name>/`.

`.agents/skills/` holds skills for agents working on this repo, not for installing: `edit-checks` adds and removes checks without changing their IDs. `.claude/skills` links to it so Claude Code finds them too.

## ai-repo-readiness-audit skill

### Components

- `SKILL.md` — entry point; describes when to use the skill and orchestrates the audit workflow
- `scripts/audit.mjs` — deterministic facts-gathering script; reads the repo filesystem and git metadata, emits JSON to stdout, or with `--save` writes it to `facts.json` in a `.ai-readiness` folder at the repo root (or to a given file) and prints the path; that folder ignores itself with its own `.gitignore`, and `trackedFiles()` and root listings leave it out, so no detector reads the audit's own scratch
- `scripts/render-report.mjs` + `scripts/lib/render-html.mjs` — renders `docs/ai-native-audit.json` → `docs/ai-native-audit.html` (`buildHtml`), grouped by ARM phase and criterion; default **Fix next** view (three easy wins + stay-on-path hint), **Full report** with status filters, failures first, and Pass/N/A collapsed, plus a menu of the numbered phases that appears beside the page once you scroll past the ARM journey card. Fail/Partial rows carry a hidden “Doesn't apply” control; it stays invisible in the shared HTML file until `serve-report` confirms interactive mode
- `scripts/serve-report.mjs` + `scripts/lib/serve-report.mjs` — serves the report on `127.0.0.1` only; `GET /api/capabilities` unlocks the skip UI; `POST`/`DELETE /api/skips` write `skip: { reason }` on the sibling audit JSON, persist the same skip into the audited repo's `.ai-readiness.jsonc` (via `saveSkip` in `config.mjs`, so the next audit keeps it), and rebuild the HTML
- `scripts/worklist.mjs` — prints what the LLM scores from: every `final` verdict on one line, then each open check with its script verdict and its own rubric from `references/checks.md`
- `scripts/write-audit.mjs` + `scripts/lib/write-audit.mjs` — writes `docs/ai-native-audit.json` from the facts and the LLM's changes file (judgment checks, changed candidates, overrides, narrative); every check the file leaves out keeps the script's verdict
- `scripts/summary.mjs` — prints the end-of-audit summary for chat (score, phases, report path) from the audit JSON; the agent opens the HTML report itself and passes `--opened` when it did; `--top` lists the Fix next picks; a shallow clone adds a warning naming the checks it skews and `git fetch --depth=500`. Scores come from `scripts/lib/report-data.mjs`, shared with the renderer
- `scripts/deterministic-report.mjs` + `scripts/lib/deterministic.mjs` — script-only report: `final` verdicts scored, all other checks listed in `not_evaluated[]`, written to `docs/ai-native-audit.deterministic.{json,html}` with `mode: "deterministic"`
- `scripts/lib/` — one fact module per ARM phase (`foundations.mjs`, `wayfinding.mjs`, `tight-loops.mjs`, `safe-passage.mjs`, `handoff.mjs`, `momentum.mjs`), plus `headless.mjs`, which `tight-loops.mjs` calls for Check `headless-dev-loop` (whether the documented build and test commands need Docker, a running service, a signed-in CLI or a linked account, locally or, for tests, in CI), and `arm-phases.mjs` giving each check its one ARM phase and criterion from `checks.json`; `lib/detectors/` holds the shared detectors (`inventory.mjs` plus `inventory/` helpers for path scan, format parsers, task runners, workspaces and test-file ecosystems; `agents-md.mjs`, `docs.mjs`, `skills.mjs`, `mcp.mjs`, `guardrails.mjs`, `security.mjs`, `ci-access.mjs`, `code-review.mjs`, `owners.mjs`, `specs.mjs`, `markdown.mjs`, `jsonc.mjs`, `bootstrap.mjs` (setup entries, who names them and their prompt markers, for Check `non-interactive-bootstrap`), `online.mjs`, `remote-workflows.mjs` (parses a GitHub reusable workflow call into another repo and reads that file from a folder of local clones or, with `--online`, through `gh api`; `utils.mjs`'s `ciText` follows these calls, bounded per run, and records the ones it couldn't read), `doc-refs.mjs` (commands and paths the key docs name, checked against the repo for Checks `doc-paths-resolve` and `docs-match-code`), `test-overlap.mjs` (per-test coverage and mutation testing tools, the targets, CI steps and docs that run or name them, for Check `test-overlap`, which `momentum.mjs` gathers through `tight-loops.mjs`'s `buildTestOverlap`), `network.mjs` (TLS bypasses, CA-file overrides, hard-coded proxies, Node scripts that ignore proxy settings and history-dependent tooling for Check `restricted-network-ready`), `utils.mjs`, `comments.mjs` (source text with comments blanked, so an env var quoted in a comment isn't read as one), `history.mjs` (whether the clone is shallow, the checks whose history that cuts off, and the bounded deepen; the facts' `git_history`), and `not-source.mjs`: committed copies of this engine and linguist-vendored/-generated paths, left out of the source counts); `online.mjs` (host settings, CI runs and, on GitHub, hosted PR check apps such as SonarQube Cloud, from an allowlist in that file) and `remote-workflows.mjs` are the only modules that reach the network, and only with `--online`
- `scripts/docs-judge-input.mjs` + `scripts/lib/docs-judge-input.mjs` — builds the docs judge's input for one key doc (the doc, the current content of what it names, and the code commits since it changed, capped at about 60 KB; in a shallow clone it starts with a warning that the commit list is cut off); the skill's model judges it with `references/docs-judge.md`, and its findings score Check `docs-match-code`
- `scripts/lib/config.mjs` — loads and validates the audited repo's optional `.ai-readiness.jsonc` (pre-flight `answers`, detector `paths`, `skips` with reasons), merges answers flag > config, generates the template, and fills answers into the file without losing its comments (`--save-config`); guide in `references/config.md`
- `scripts/lib/harness.mjs` — the only caller of the fact builders. `audit.mjs` parses argv, exit codes and `--save`, and calls `gatherFacts`. Detectors run in a fixed order; Tight Loops start commands still feed Foundations. One `RunContext` per audit (`scripts/lib/runtime/context.mjs`) holds the scan caches: tracked files, file reads, CI text, the remote-workflow reader and the task-runner index
- `scripts/lib/verdicts.mjs` — **Verdicts**: `buildVerdicts` adds a `verdicts` key (`status`, `evidence`, `remediation`, `confidence`, `inputs`) to the facts. It loads every `scripts/lib/checks/<id>.mjs` that exports `check` (`id`, `needs`, `score`) and applies the shared policy (briefing, unattended N/A, unread remote workflows, gates, the 200-character clip, skips); shared helpers live in `scripts/lib/checks/lib/<topic>.mjs`; contract in `references/verdicts.md`; `scripts/lib/verdicts/mcp-harness.mjs` records, with sources, which MCP files and keys each harness reads and whether it defers tools (Checks `mcp-server-docs`, `mcp-on-demand` and `mcp-scoped`); `scripts/lib/verdicts/harness-facts.mjs` records, with sources, the skills folders, plugin manifests and plugin settings files each harness reads (Check `skills-in-every-harness`) and where each enforces guardrails (Check `destructive-action-guardrails`) and no-go paths (Check `no-go-zones`); `scripts/lib/checks.json` holds every check's phase, criterion, title, method and why in report order, loaded by `checks.mjs`
- `references/checks.md` — per-check rubrics loaded at scoring time
- `references/config.md` — the `.ai-readiness.jsonc` guide
- `references/docs-judge.md` — the docs judge prompt and how its findings score Check `docs-match-code`
- `references/checklist.md` — the canonical Liatrio AI Native Repo Checklist (source of truth)

Flow: config (`.ai-readiness.jsonc`) → facts (`audit.mjs` calls `scripts/lib/harness.mjs`, which picks the `briefing`: the one instruction file, AGENTS.md or CLAUDE.md, that every briefing check and AGENTS.md reader uses) → verdicts (config `skips` tag them, verdicts unchanged) → worklist → LLM confirms `candidate`, judges the rest and writes only its changes → `write-audit.mjs` writes the audit JSON.

### Readiness audit refresh

`.github/workflows/readiness.yml` runs this skill on the repo itself with the agent, weekly and on demand, and opens a PR from the bot branch `chore/audit-refresh` with the refreshed `docs/ai-native-audit.{json,html}`. It is report-only. Setup, auth, guardrails and the Octo STS policy (`.github/chainguard/readiness.sts.yaml`) are in `docs/DEVELOPMENT.md`, "Readiness audit refresh".

### Prompt evals

`evals/` tests the skill's prompts with promptfoo, apart from the `node:test` suites. `evals/prompts/unit.mjs` builds a check's input the way a real audit does: it imports the rubric parser in `scripts/lib/worklist.mjs` that `worklist.mjs` uses, so evals always test the rubric text the skill ships, and `evals/lib/fixture-repo.mjs` commits each case's files from `evals/cases/<check-id>.yaml` to a temporary repo and runs the real `audit.mjs`, so the facts come from the shipped detectors. `evals/providers/anthropic.mjs` calls Claude through `@anthropic-ai/sdk`, which finds its own credentials (a local sign-in, an API key, or workload identity federation in CI), and `evals/lib/assert-changes.mjs` grades judgment and format apart. promptfoo and the SDK are dev dependencies; the skill itself still runs on Node.js built-ins only. How to run them: `docs/DEVELOPMENT.md`, "Prompt evals".

### Audit output schema

```text
docs/ai-native-audit.json
  schema_version, generated_at, target_commit, engine_commit, skill_version,
  run: { model, started_at, finished_at, duration_seconds },
  scope, target_harnesses, is_monorepo
  config?: { path, found, answers_applied, paths_applied, skips_applied, warnings }
  config_save?: { path, status: "saved"|"unchanged"|"opted-out"|"refused"|"unattended", found, created, saved, kept }
  git_history?: { shallow: true, commits, checks[], deepen_command, warning }   (shallow clones only)
  unattended?: { trigger: "flag"|"env:AI_READINESS_UNATTENDED"|"env:CI", inferred: [answer key], not_found: { <answer key>: [check id] } }
  summary: { pass, partial, fail, na, narrative }
  checks[]: { id, number, section, title, arm: { phase, criterion }, status, evidence, remediation,
              method?: "script"|"ai"|"hybrid", why?, checked?, found?, verdict_why?,
              skip?: { reason }, effort?: { scope, friction, band, size, why } }
```

`effort` (optional; absent on older or unsized audits, and not tied to `schema_version`) sizes the fix for one check: `scope` and `friction` (low, medium or high) give a `band` (`<1h`, `half-day`, `1-2d`, `multi-day`) and a `size` (S, M, L, XL) through the matrix in `scripts/lib/effort.mjs`; `why` is a one-line reason (it starts with `Override:` when the model departs from the matrix). A separate sizing pass, `scripts/apply-effort.mjs`, writes it after `write-audit.mjs`, only on Fail/Partial checks that have a remediation and aren't skipped. It is absent on Pass, N/A and skipped checks, and on deterministic reports. Fix next (`render-report.mjs` and `summary.mjs --top`) sorts by size first (S before XL) when any check is sized and falls back to remediation length when none is.

Explain fields (`method`, `why`, `checked`, `found`, `verdict_why`) answer “how was this scored?” (issue #8). `write-audit.mjs`, the deterministic report, and the renderer fill them via `lib/check-explain.mjs` (the agent’s changes file stays `[status, evidence, remediation]` only).

`target_commit` is the audited repo's HEAD SHA; `engine_commit` is the git SHA of the tree containing `scripts/audit.mjs`. Both come from the facts script (`schema_version` 11+). `skill_version` is the skill's semantic version, `metadata.version` in its `SKILL.md`, read by `scripts/lib/skill-version.mjs` (facts `schema_version` 22+); it is there with or without a git checkout, and `null` in reports written before versioning. CI bumps it on every merge to `main` (see `docs/DEVELOPMENT.md`, Releases).

`run` (audit `schema_version` 2+) says what produced the report, so two reports can be compared. `model` is the model ID the skill's model writes in its changes file (`null` when it leaves it out). `started_at` is the facts' `generated_at` and `finished_at` is when `write-audit.mjs` ran; `duration_seconds` between them is the model's scoring time (pre-flight questions come before the last facts run, so time waiting on a person isn't counted). When the report has a `run` block, the HTML header shows the model, the run time and the engine commit (when `engine_commit` is set); older reports show none of them.

Status values: `"Pass"` | `"Partial"` | `"Fail"` | `"N/A"`

## Key design decisions

- **ARM journey order**: sections are the six ARM phases, and `scripts/lib/checks.json` lists each phase's criteria and their checks in order, so the checklist, rubrics, JSON and HTML all read Foundations → Momentum.
- **Stable check IDs**: every check has a kebab-case `id` in `scripts/lib/checks.json`, and the check modules, ARM groups, rubric, changes and effort files, audit rows and config `skips` key on it. The report numbers checks by their place in that list and never shows IDs, so adding or removing a check renumbers the report without touching any other check's key. A new scripted check is `scripts/lib/checks/<id>.mjs`. `checks.json` keeps its phase, place, title and method. The harness discovers the module; shared helpers go in `scripts/lib/checks/lib/<topic>.mjs`.

- **Scripted vs. judgment checks**: `audit.mjs` gathers facts and scores what it can; the LLM confirms `candidate` verdicts and judges checks requiring interpretation. This split keeps the script fast and the LLM work focused.
- **Repo config as an escape hatch**: the optional `.ai-readiness.jsonc` is written by hand, or filled with the pre-flight answers by the skill's `--save-config` rerun, and honored by the scripts with no agent. Flags beat config answers. With `--unattended`, `AI_READINESS_UNATTENDED=1` or a truthy `CI` (no one can answer) flag answers are the agent's inferences and are never saved, and an answer it couldn't find makes each check that needs it a `final` N/A (`ANSWER_NEEDS` in `scripts/lib/verdicts.mjs`) instead of assuming a value; a skip sets a check aside with a reason but never its verdict, and reports show scores with and without skips.
- **Final vs. candidate verdicts**: the script scores computable checks itself. `final` verdicts reach the audit JSON unchanged unless the LLM overrides one with an `Override: <reason>` note, and the LLM confirms `candidate` verdicts against the cited files. Answer-dependent checks are `final` once `--harnesses` / `--monorepo` are passed.
- **No external dependencies**: Scripts use only Node.js built-ins. Skills are pure markdown — no build step, no package installs at runtime.
- **Skills as packages, not inlined content**: All workflow knowledge lives in skill files loaded on demand, not in AGENTS.md, keeping context overhead low.
