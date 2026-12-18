# Plan: promptfoo evals for the readiness skill's prompts

Status: draft for review. Nothing is installed and no model has been called.

## Scope

`references/checks.md` holds 95 checks, not 98: 43 always `final`, 22 `final` with
`candidate` states, 23 `candidate` and 7 `judgment` (the 6 listed in the brief plus
`docs-match-code`). The always-`final` 43 stay with `node --test`. The other prompts are
the 7 judgment rubrics, the 23 candidate Confirm steps and the docs judge prompt.

## How a unit eval builds its input

A real run gives the model SKILL.md Step 3, the worklist entry for one check, the facts
it points at and the files it opens. The unit prompt function rebuilds that from the
shipped files at run time:

- **System:** SKILL.md's Step 3 and the Step 4 entry format, sliced by heading.
- **User:** the check's worklist block (section notes, rubric, `Script candidate:` line),
  the facts the rubric names, written by the real `audit.mjs` on the case's tiny repo, and
  that repo's files with line numbers. A detector change that breaks a case means the
  prompt needs updating.
- **Output asked for:** the Step 4 changes entry, `{"<id>": [status, evidence, remediation]}`,
  or `{}` to keep a candidate's verdict, as in a real run.

`worklist.mjs` parses checks.md inline, so a prerequisite PR (Phase 0) moves the parsing
into `scripts/lib/worklist.mjs`, exporting the section parser and the open-check block
formatter. `worklist.mjs` and the evals both import it, so the eval tests the exact text the
skill ships.

**Default assertions** (JavaScript, no model grading), scored apart: *judgment*, the status
matches and the evidence cites what the case names; *format*, evidence and remediation stay
within 250 characters (Step 4's 200 plus slack), remediation is `null` on Pass and N/A, and
no check is named by ID.

## Auth: recommend a custom provider

A ~60-line provider using `@anthropic-ai/sdk` with a zero-argument `new Anthropic()`.
The SDK resolves credentials itself: `ant auth login` or `ANTHROPIC_API_KEY` locally, and
in CI the WIF variables (`ANTHROPIC_FEDERATION_RULE_ID`, `ANTHROPIC_ORGANIZATION_ID`,
`ANTHROPIC_IDENTITY_TOKEN_FILE`, plus `ANTHROPIC_WORKSPACE_ID` when the rule spans
workspaces). Why not an API-key secret: it adds a long-lived credential the repo has
avoided, and the same code wouldn't run unchanged locally and in CI. The provider caches
through promptfoo's cache helper, keyed on model, settings and prompt, and records token
usage so each run reports its cost.

Model: `claude-sonnet-5-5` only, the model `readiness.yml` audits with.

## Proof of concept: `skills-cover-org-knowledge`

Why this one: one model call per case, input almost all facts (`skill_packages`,
manifests) plus at most one SKILL.md, no git history, all four statuses reachable, and
real judgment (repo-tied vs general-purpose, the `stub` flag as a hint). It exercises every
piece later phases reuse: rubric slicing, provider, cache and assertions. `ai-code-review`
is smaller, but nearly copies a facts field, so it would prove plumbing, not judgment.

| Case | Fixture | Expect | Evidence must cite |
| --- | --- | --- | --- |
| Tied skill | repo's own deploy skill and a brainstorming skill | Pass | the deploy skill |
| General only | brainstorming, generic review, an `engine_copy` audit skill | Partial | the general skills |
| Some stubs | tied skill and a `stub: true` frontmatter-only SKILL.md | Partial | the stub |
| All stubs | two empty SKILL.md files | Fail | both stubs |
| No skills | `detected: false`, one untracked package | N/A | `skill_packages.detected` |
| Framework not in deps | React skill in a Go repo, brainstorming | Partial | the React skill |
| False stub flag | `stub: true` but the SKILL.md has real repo guidance | Pass | that skill |

**It worked when:** all 7 cases pass on 3 repeated runs (21 of 21); a re-run makes 0 API
calls; the run reports its cost (estimate: ~4k input and ~1k output tokens a call, about
$0.02, so ~$0.45). It runs locally; CI comes last.

## Phases

Call counts are the 3-run exit run. Unit calls cost ~$0.02, docs judge ~$0.04, agent runs
~$0.30.

| # | Prompts | Level | Tests | Fixtures | Calls | Exit to next phase |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | Move rubric parsing to `scripts/lib/worklist.mjs` | none | node tests | none | 0 | worklist output unchanged |
| 1 | PoC above | unit | 9 | facts and SKILL.md | 27 | PoC criteria above |
| 2 | `ai-code-review`, `independent-ai-review`, `monorepo-skill-scoping` | unit | 18 | facts slices, skill frontmatter | 54 | every case 3/3 |
| 3 | `human-review`, `docs-match-code` scoring | unit | 9 | AGENTS.md, CONTRIBUTING, PR template, judge findings | 27 | every case 3/3 |
| 4 | Docs judge prompt | unit | 6 | script-built git repos fed to the real `judgeInput` | 18 | 3/3; no high or medium finding on clean docs |
| 5 | 8 candidates confirmed from briefing and doc lines | unit | ~32 | doc snippets and facts | ~96 | 3/3, each changes-the-verdict case included |
| 6 | 12 candidates confirmed from configs, scripts and tests | unit | ~48 | config, hook, compose and test files | ~144 | as Phase 5 |
| 7 | `sensitive-data-care`, `mcp-scoped`, one docs-judge end to end | agent | ~10 | 2–3 small synthetic repos | ~30 | 3/3; cost per run recorded |
| 8 | CI | n/a | all | cache restored in CI | changed prompts only | green on main for 2 weeks |

Phase 5: `agents-md-non-discoverable`, `skill-and-tool-direction`,
`commit-and-branch-conventions`, `docs-kept-current`, `repo-structure-documented`,
`no-go-zones`, `mcp-server-docs`, `development-guide`.
Phase 6: `agent-tool-hooks`, `agent-sandbox`, `env-only-configuration`,
`local-service-stand-ins`, `smoke-tests`, `clone-to-running`, `hands-on-run-path`,
`readable-test-cases`, `multi-dimension-review`, `reversible-releases`,
`incident-playbooks`, `errors-become-work`.

Changes from your order, and why:

- **The docs judge moves after the judgment checks.** Its input runs up to 60 KB, needs
  fixture repos with commit history, and its findings are fuzzier to assert. The cheap
  judgment phases settle the harness first.
- **Candidates split by what the model reads**, not by section: doc lines need only text
  snippets; configs and tests need realistic files and more fixture work.
- **Agent level holds only the two candidates that may need the model to search code**
  ("score it from the code", "tools the repo doesn't use"). Every other Confirm step reads
  cited lines a fixture can supply.

The working exit bar is 3 of 3 runs per case, so a pass is repeatable; settle it once the
PoC shows how flaky cases are. A failing case is triaged as a rubric or a fixture fix.
Each check also gets two edge cases: inputs a real repo plausibly has, where the
rubric still decides the status but the wording is stretched.

**Cleanup: rubric gaps.** Fix later with `edit-checks`; their cases are skipped until then.

- `coding-standards` maps no evidence to Pass, Partial, Fail or N/A, so no case can assert
  a status until the rubric says what each means.
- `monorepo-skill-scoping` doesn't say what a monorepo with no skills scores.
- `ai-code-review` says "otherwise use the Step 2 answer" but not what to score when a
  review workflow is detected, its tool is unknown (`needs_user_confirmation: true`) and
  `answers.ai_review` is unset.
- `ai-code-review` gives Partial only for the user's "Partially", not for partial coverage the
  repo shows. The model scored CodeRabbit review only on request Partial (3/3) but a review
  only on labeled PRs Pass (3/3): the same coverage, scored differently.
  Its case is removed until the rubric decides; add it back then (`.coderabbit.yaml` with
  `auto_review.enabled: false`, CONTRIBUTING.md saying to comment `@coderabbitai review`).
- `independent-ai-review` scores `model_separation` `"same"` as Fail, so a Claude Code
  review workflow in CI fails (3/3), though a CI run is the fresh context the title allows.
  Rubric or detector to settle; the case expects Fail until then.
- `architecture-docs-referenced` says "the docs you confirmed for 22 and 9", and the
  Wayfinding notes cite "17 and 18" and "39": stale check numbers. In isolation the model
  can't resolve them.
- Step 4 says "quote the JSON field name when citing the facts", so evidence reads
  `code_review.ai_review_inferred.configured is true`, which means nothing to a reader of
  the HTML report and pushes evidence past 200 characters (median 208 in Phase 2). Say what
  the fact shows in plain words instead, then drop the eval's 50-character slack.
- Binary by design, so no case is needed: `docs-kept-current` (Pass or Fail),
  `ai-code-review` and `human-review` (no N/A).

## File layout

```text
evals/
  promptfooconfig.yaml        provider, judgment and format asserts, cases/*.yaml
  cases/<check-id>.yaml       one file per check: each case's repo files and expected result
  providers/anthropic.mjs     custom provider: SDK client, promptfoo cache, usage
  prompts/unit.mjs            Step 3 system prompt plus worklist block, facts, files
  prompts/docs-judge.mjs      runs judgeInput on a built case repo
  lib/fixture-repo.mjs        commits a case's files to a temp repo, runs audit.mjs, caches facts
  lib/facts-slice.mjs         keeps the facts keys the rubric names
  lib/assert-changes.mjs      judgment and format assertions
  summarize.mjs               per-case judgment and format counts after each run
```

`promptfoo` and `@anthropic-ai/sdk` become devDependencies; the skill package gets no new
runtime dependency. ESLint and knip get `evals/` entries. npm scripts:

- `npm run prompt-eval`: `promptfoo eval -c evals/promptfooconfig.yaml` (cache on).
- `npm run prompt-eval:repeat`: the same with `--repeat 3`, for phase exits. promptfoo caches each repeat apart.

## CI (Phase 8)

Proposed trigger: push to `main` when `ai-repo-readiness-audit/SKILL.md`,
`references/**` or `evals/**` change, plus `workflow_dispatch`. Rubric edits are what
evals guard, so a later step could add same-repo PRs carrying an `evals` label; fork PRs
never get the OIDC token. The cache directory is restored with `actions/cache`, keyed on
those paths, so unchanged prompts cost nothing.

Admin setup: a federation rule (or an edit to the current one) that accepts the new
workflow's token subject, plus a wider rule if same-repo PRs are added; a workspace for
evals with a spend limit; and a CI step that writes the GitHub OIDC token to
`ANTHROPIC_IDENTITY_TOKEN_FILE`. Adding the workflow needs your confirmation under the
repo's guardrails.

## Open questions

1. The 22 `final` checks with `candidate` states (e.g. `front-door-readme`,
   `doc-paths-resolve`, `headless-dev-loop`) are model-confirmed in real runs. Test those
   states (about 45 tests) in a phase after Phase 6, or fold them into Phases 5 and 6?
