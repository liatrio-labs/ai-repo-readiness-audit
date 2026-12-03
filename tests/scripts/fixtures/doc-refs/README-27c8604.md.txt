# ai-repo-audit skills

A collection of [Agent Skills](https://agentskills.io/) for auditing repositories against the [Liatrio AI Native Repo Checklist](./ai-readiness/checklist.md). Each skill lives in its own subdirectory so this repo can grow to host multiple skills.

## Skills

- [`ai-readiness/`](./ai-readiness/SKILL.md) — Audits a repo against Sections 1 (Agent Instruction Files), 2 (Skills and Progressive Disclosure), and 4 (Deterministic Guardrails). Writes results to `docs/ai-native-audit.md`. Sections 3 and 5–8 not yet implemented.

## Install

Install all skills from this repo:

```
npx skills add <owner>/<repo>
```

Or a single skill:

```
npx skills add <owner>/<repo> -s ai-readiness
```

Run from inside the repo you want audited, then ask your agent to "run the AI readiness audit" (or similar).

## What it checks

See [`ai-readiness/checklist.md`](./ai-readiness/checklist.md) §§1, 2, and 4. The skill produces a per-item table with status (Pass / Partial / Fail / N/A), evidence, and a one-line remediation per gap.

## What it does not do

- Does not modify any file other than `docs/ai-native-audit.md`.
- Does not auto-fix findings — the report is the deliverable.
- Does not yet cover Sections 3 or 5–8 of the checklist.
