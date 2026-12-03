# Batch AI-Readiness Audit Prompt

Use this prompt to re-run the `ai-repo-readiness-audit` skill against the standard test corpus.
Paste it directly into a Claude Code session from the repo root.

---

The goal is to test the `ai-repo-readiness-audit` skill from this repo against the following repos:

- <https://github.com/modelcontextprotocol/conformance>
- <https://github.com/vercel-labs/skills>
- <https://github.com/storybookjs/storybook>
- <https://github.com/Azure/azure-sdk-for-net>
- <https://github.com/liatrio-labs/emerald-grove-pet-clinic>
- <https://github.com/ghostty-org/ghostty>
- <https://github.com/angular/angular>
- <https://github.com/zavora-ai/adk-rust>

Each repo should be tested in isolation using the skill at
`ai-repo-readiness-audit/scripts/audit.mjs` and `ai-repo-readiness-audit/SKILL.md`.

**Interactive question defaults (apply these without asking):**

- **Monorepo?** Best-guess per repo — detect from top-level structure after cloning.
  Known monorepos: `storybook` (`code/` or `packages/`), `azure-sdk-for-net` (`sdk/`),
  `angular` (`packages/`), `adk-rust` (Cargo workspace). All others default to No unless
  the clone reveals clear multi-package evidence.
- **Target harnesses?** Detect from repo: `.cursor/` → Cursor, `.claude/` → Claude Code,
  `.windsurf/` → Windsurf, `AGENTS.md` or `.kiro/` → Other (AGENTS.md-compliant).
  If nothing is detected, default to `[Claude Code, Other (AGENTS.md-compliant)]`.
- **Specs?** Answer `no` unless `specs.planning_mentions` names an issue tracker for specs. Most repos
  should then fail "Planning workflow is written down". `emerald-grove-pet-clinic` commits
  specs under `docs/specs/`, so it should also fail "Spec files are not committed to source control".

**Output:** Copy each clone's `docs/ai-native-audit.json` and `.html` to
`reports/corpus/<repo-name>/` (gitignored), where `<repo-name>` is the GitHub repo
name (e.g. `conformance`, `storybook`).

Run all repos in parallel using background agents, one per repo. Report a summary table
(Pass / Partial / Fail / N/A) for each repo once all agents complete.
