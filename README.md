# AI Repo Readiness

[![PR Checks](https://github.com/liatrio-labs/ai-repo-readiness-audit/actions/workflows/pr-checks.yml/badge.svg)](https://github.com/liatrio-labs/ai-repo-readiness-audit/actions/workflows/pr-checks.yml)
[![Latest release](https://img.shields.io/github/v/release/liatrio-labs/ai-repo-readiness-audit)](https://github.com/liatrio-labs/ai-repo-readiness-audit/releases/latest)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)

Find out how ready a repository is for AI coding agents, and what to fix first.

AI Repo Readiness is an [Agent Skill](https://agentskills.io/) that audits any git repository against the [AI Native Repo Checklist](./ai-repo-readiness-audit/references/checklist.md). The audit checks the things that decide whether an agent can work in a repo safely and well: instruction files, docs that match the code, guardrails, fast feedback loops, security gates, review practices and release hygiene. It produces a scored report with evidence and a one-line fix for every gap.

## What it checks

About 90 checks, grouped into the six phases of the ARM journey:

| Phase | What it looks at |
| --- | --- |
| Foundations | A fresh clone builds and runs: README, lockfiles, setup path, env samples, ignore rules |
| Wayfinding | Agents can find their way: `AGENTS.md` / `CLAUDE.md`, long-form docs, skills, MCP config, contracts, doc paths that resolve |
| Tight Loops | Fast, local feedback: linting and tests in pre-commit, strict types, one-command tests, coverage floors |
| Safe Passage | Safety nets: secrets, SAST / SCA / secrets scanning, update bots, workflow permissions, action pinning, agent sandboxing |
| Handoff | Work moves cleanly: specs, issue templates, observability, reversible releases, incident playbooks |
| Momentum | Agents actually work the repo, and it keeps improving |

Each check scores **Pass**, **Partial**, **Fail** or **N/A**, with the evidence behind the verdict. A bundled script scores most checks deterministically from the files in the repo; the agent confirms those and judges the rest.

## Skills

- [`ai-repo-readiness-audit`](./ai-repo-readiness-audit/SKILL.md) audits a repo and writes `docs/ai-native-audit.json` and an HTML report, `docs/ai-native-audit.html`. It changes nothing else, apart from an optional `.ai-readiness.jsonc` that saves your answers for the next run and a `.ai-readiness/` working folder that git ignores.

## Requirements

- [Node.js](https://nodejs.org/) 22 or later, and `git`.
- An agent that supports Agent Skills, such as [Claude Code](https://claude.com/claude-code), Cursor or another harness that reads `SKILL.md` packages.
- Optional: the `gh`, `glab` or `az` CLI, signed in or with a token in its environment (such as `GH_TOKEN` or `GITLAB_TOKEN`), if you want the audit to read branch protection and CI settings from your host (`--online`). Without it the audit makes no network calls.

## How it runs

This skill runs in the coding agent and harness you already use. The instructions are Markdown; the checks are local scripts on your machine. Nothing is sent to Liatrio — we do not run servers that receive your repository or audit data. What the audit reads stays with you and the agent you have approved.

We encourage you to read the skill and scripts before you run them, as you would with any tool you trust with a repository.

By default an interactive audit does not call the network unless you allow `--online`. In CI or other unattended runs, the skill may add `--online` on its own when it finds your Git host CLI. Those calls are still read-only, through that CLI, and go to your host — not to Liatrio.

## How it works

You ask the agent to run the audit. Local scripts gather facts and score what they can from the files on disk; the agent confirms those verdicts, judges the checks that need a read, and writes the report.

```mermaid
flowchart TD
  subgraph kick [1 Kickoff]
    direction TB
    ask[Ask the agent to run the AI readiness audit]
    load[Agent loads the ai-repo-readiness-audit skill]
    ask --> load
  end

  subgraph det [2 Scripts]
    direction TB
    facts[audit.mjs gathers facts from the repo]
    preflight[Pre-flight answers: harnesses, monorepo, ...]
    score[Script scores checks: final and candidate verdicts]
    facts --> preflight --> score
  end

  subgraph nondet [3 Agent]
    direction TB
    worklist[worklist.mjs lists open checks]
    judge[Agent confirms candidates and judges AI-only checks]
    changes[Agent writes a changes file]
    worklist --> judge --> changes
  end

  write[write-audit.mjs merges script and agent decisions]
  render[render-report.mjs builds docs/ai-native-audit.html]

  kick --> det --> nondet --> write --> render
```

For CI, or a quick look without an agent's judgment, run `deterministic-report.mjs` instead — it keeps the script's `final` verdicts and leaves the rest unevaluated. More detail is in [Architecture](./docs/ARCHITECTURE.md).

## Install

Install the skill with the [`skills`](https://github.com/vercel-labs/skills) CLI:

```sh
npx skills add liatrio-labs/ai-repo-readiness-audit
```

These commands ask a few questions when run at a terminal. In a setup script, CI job or cloud agent with no terminal, pass `-y` and name your agent so nothing prompts:

```sh
npx skills add liatrio-labs/ai-repo-readiness-audit -y --agent claude-code
```

Use `--agent '*'` for every agent the CLI knows. A project install like this one adds files to the repo you run it in (`.agents/`, `.claude/skills` and `skills-lock.json`). If you only want to audit the repo, not commit the skill to it, install for your user instead with `-g`:

```sh
npx skills add liatrio-labs/ai-repo-readiness-audit -g -y --agent claude-code
```

Claude Code and Codex can also install it as a plugin from this repo's marketplace, and update it from there. In Claude Code (2.1.275 or later):

```text
/plugin install ai-repo-readiness-audit --marketplace liatrio-labs/ai-repo-readiness-audit
```

In Codex:

```sh
codex plugin marketplace add liatrio-labs/ai-repo-readiness-audit
codex plugin add ai-repo-readiness-audit@ai-repo-readiness-audit
```

You can also copy the `ai-repo-readiness-audit/` folder into your harness's skills directory. For Claude Code that is `~/.claude/skills/` for every project, or a `skills` folder under `.claude` for one project.

## Quick start

1. Open your agent in the repo you want to audit.
2. Ask it to "run the AI readiness audit".
3. Answer a few short questions (which agents you use, whether it's a monorepo, where your specs live). The answers are saved to `.ai-readiness.jsonc` so later runs skip them, unless you say not to.
4. Open `docs/ai-native-audit.html` to read the report.
5. To pick what to fix first, ask the agent for "the top 3 things to fix".

### Script-only report

For CI, or a quick look without an agent's judgment, run the deterministic report. It scores only the checks the script can settle on its own:

```sh
node <skill-dir>/scripts/deterministic-report.mjs --harnesses claude-code --monorepo no
```

It writes `docs/ai-native-audit.deterministic.json` and `.html`. `<skill-dir>` is wherever the skill is installed.

## Example output

At the end of a run the agent prints a summary like this one, from this repo's own audit:

```text
 AI READINESS AUDIT · ai-repo-readiness
 ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  Score  █████████████░░░░░░░  66%
         Well along

  ✔ 40 pass  ◐ 11 partial  ✘ 18 fail  – 19 n/a

 BY PHASE
  Foundations   ███████████░░  86%   2 to fix
  Wayfinding    ███████████░░  86%   6 to fix
  Tight Loops   █████████░░░░  67%   6 to fix
  Safe Passage  █░░░░░░░░░░░░   6%   8 to fix
  Handoff       █████████░░░░  67%   3 to fix
  Momentum      ████░░░░░░░░░  30%   4 to fix
```

The HTML report has a section per phase, the evidence and fix for every check, and a short "Fix next" list of the highest-leverage changes. See [`docs/ai-native-audit.html`](./docs/ai-native-audit.html) and [`docs/ai-native-audit.json`](./docs/ai-native-audit.json) for a full example.

## Configuration

An optional `.ai-readiness.jsonc` at the audited repo's root holds your pre-flight answers, extra paths for the detectors, and checks your team has deliberately set aside, each with a reason. See [`ai-repo-readiness-audit/references/config.md`](./ai-repo-readiness-audit/references/config.md).

## Documentation

- [Architecture](./docs/ARCHITECTURE.md): how the skills, scripts and report fit together.
- [Development guide](./docs/DEVELOPMENT.md): running the audit script, tests and releases.
- [The checklist](./ai-repo-readiness-audit/references/checklist.md): every item the audit scores, and why it matters.
- [Supported stack](./docs/SUPPORTED-STACK.md): the languages, tools, CI systems, Git hosts and agent harnesses the checks recognise.
- [Changelog](./CHANGELOG.md): where release notes live.

## Contributing

Contributions are welcome — wrong verdicts on real repos, new checks, and doc fixes especially. See [CONTRIBUTING.md](./CONTRIBUTING.md) for setup, tests and how to open a pull request.

A few conventions to know up front: [conventional commit](https://www.conventionalcommits.org/) titles (`type(scope): message`), branches named `feature/…` or `fix/…`, and stable kebab-case check IDs (use the [`edit-checks`](./.agents/skills/edit-checks/) skill before adding or rewording a check). Once: `script/setup`. Before you push: `npm run lint && npm test`.

## Support

- Questions, bugs and feature requests: [open an issue](https://github.com/liatrio-labs/ai-repo-readiness-audit/issues/new/choose).
- Security problems: report them privately, as described below.

## Security

Please report vulnerabilities privately, as described in [SECURITY.md](./SECURITY.md), not in a public issue.

## License

Copyright 2026 Liatrio. Built and maintained by [Liatrio](https://www.liatrio.com/).

Licensed under the [Apache License, Version 2.0](./LICENSE). Unless required by applicable law or agreed to in writing, software distributed under the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.
