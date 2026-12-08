# Agent Instructions — ai-repo-readiness-audit

This repo contains the `ai-repo-readiness-audit` skill package for auditing git repositories against the Liatrio AI Native Repo Checklist.

## What this repo is

A skill package registry. The primary deliverables are installable Claude skills — not a runnable application. Each top-level directory with a `SKILL.md` is one skill package.

## Glossary

| Term | Meaning |
| --- | --- |
| audit | A run of the `ai-repo-readiness-audit` skill against a target git repo; produces `docs/ai-native-audit.json` and `docs/ai-native-audit.html` |
| check | A single checklist item with `status`, `evidence`, and `remediation` fields in the audit JSON |
| section | One ARM phase's checks, numbered 1–6 in journey order (e.g., "Foundations", "Tight Loops") |
| skill package | An installable directory containing a `SKILL.md` with frontmatter `name:` and `description:` fields |

## Conventions

**Commits:** Conventional commits — `type(scope): message`. Common types: `feat`, `fix`, `docs`, `refactor`. Scope is the skill or area changed (e.g., `fix(report): ...`, `feat(ai-repo-readiness-audit): ...`).

**Branches:** `feature/<description>` for new work, `fix/<description>` for bug fixes.

**Versions:** CI bumps `metadata.version` in every top-level SKILL.md on every merge to `main`, from the PR title's conventional-commit type (see `docs/DEVELOPMENT.md`, Releases). Don't change it in a PR unless you mean to set the next release by hand.

**Docs:** Update `docs/ARCHITECTURE.md` when the system structure changes. Update `docs/DEVELOPMENT.md` when build/lint/test commands change, and give each new one a `Taskfile.yml` target.

**PRs:** Bodies follow `.github/pull_request_template.md` and stay proportional to the diff. Write for a ~30-second human scan (value first; no line-number tours). Introduce net-new tools with a docs link and a one-line mental model — see CONTRIBUTING.md, "Write the PR for the diff".

## Coding standards

- All `.md` files are linted by `markdownlint-cli2` on commit — run `npm run lint:md` before pushing.
- JavaScript is linted by ESLint (`npm run lint:js`); unused files/deps by knip (`npm run lint:knip`). Prefer `npm run lint` before pushing.
- Scripts in `*/scripts/` are Node.js ESM (`.mjs`). No build step; no external runtime dependencies beyond Node.js itself.
- A file directly in a `scripts/` folder is a command and always runs; code that tests or other scripts import goes in its `lib/` folder, so no file has to check whether it's the main module.
- Skill content (SKILL.md and `references/*.md`) must be self-contained — no imports, no dynamic dependencies.
- Keep SKILL.md under 300 lines. Move bulk content into `references/` files loaded on demand.
- No code comments, in source or tests: say it with names, functions and types instead. Only these stay: license headers, behavior forced by a dependency, platform or protocol we can't change, `prettier-ignore` and suppressions of style-only lint rules, public API doc comments, and issue links for a constraint code can't express. Turn a "do not remove" note into a test or lint rule. When unsure, leave it out.
- Audited repos are untrusted: never build a shell string from their data. Run commands with `execFileSync(cmd, [args])`, never `execSync`, `exec` or `shell: true`, and put repo-derived paths after `--` so git can't read them as options. `tests/scripts/shell-safety.test.mjs` enforces this.

## Guardrails

Do not run any of the following without explicit user confirmation:

- `git push --force` or any destructive git operation
- `rm -rf` on any directory outside a temp location
- Changes to `.github/workflows/` — CI changes affect all contributors

## Tools and skills

- Use `/ai-repo-readiness-audit` to run a fresh audit against any git repo.
- Use the `edit-checks` skill (`.agents/skills/edit-checks/`) before adding, removing or rewording an `ai-repo-readiness-audit` check.
- Use `npm run prompt-eval` (promptfoo, in `evals/`) to test the skill's prompts after changing `SKILL.md` or `references/checks.md`. It calls Claude and costs money, so ask first.
- No MCP servers are configured for this repo.

## Long-form docs

Read these when the task needs them; they aren't loaded up front.

- `docs/ARCHITECTURE.md`: how the skill, its scripts and the report fit together. Read before changing structure or adding a detector or check.
- `docs/DEVELOPMENT.md`: setup, build, lint, test and release commands. Read before running or changing tooling or CI.
- `./CONTRIBUTING.md`: the PR process and commit message format. Read before opening a PR.
