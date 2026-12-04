---
name: edit-checks
description: Use when adding, removing, rewording or moving an ai-repo-readiness-audit check, or editing ai-repo-readiness-audit/scripts/lib/checks.json, references/checks.md or a check module. Keeps every check ID stable.
metadata:
  # For maintainers of this repo: `npx skills add` skips internal skills.
  internal: "true"
---

# Edit the check catalog

A check's ID (kebab-case, such as `front-door-readme`) is its permanent key. Saved `skips` in `.ai-readiness.jsonc`, the changes file for `write-audit.mjs`, the check modules and every audit row use it, and older reports are compared by it. The report shows numbers, not IDs, and numbers follow position, so moving a check is fine; changing its ID is not.

## Rules

- **Never rename an existing ID**, even when its title or wording changes and the ID no longer reads well. Only rename when the person explicitly asks for a breaking change; then treat it as removing the old ID and adding a new one, and say so in the PR.
- **Never reuse a removed ID.** Old configs and reports may still name it.
- **Free to change:** title, `why`, rubric wording, evidence and remediation text, method, and position in report order.
- **Record every ID** in `tests/scripts/fixtures/check-ids.json`. The guard test there fails when a recorded ID disappears without being listed as removed.
- **Score only what the checklist line asks.** Every Pass, Partial and Fail rule must trace to the words of the check's line in `ai-repo-readiness-audit/references/checklist.md`. Don't add conditions the line doesn't ask for, and don't drop a part it does ask for. If the line seems wrong, say so in the PR instead of scoring around it.
- **Don't write counts or report numbers by hand.** Docs say "most checks", not "87 of the 92"; tests get a check's report number from `numberOf(id)` in `ai-repo-readiness-audit/scripts/lib/checks.mjs`. If a count is needed, compute it from `checks.json`.

## Add a check

1. **Place it.** Pick the ARM phase and the criterion it serves from `ai-repo-readiness-audit/references/checklist.md` (the checklist wins if the two drift). Put the new ID in that criterion's `checks` list in `ai-repo-readiness-audit/scripts/lib/checks.json`, at the spot it should take in report order. Add a criterion only when no existing one fits.
2. **Describe it** under `checks` in the same file: `title`, `method` (`script` when the script's verdict is final, `hybrid` when the model confirms it, `ai` when only the model scores it) and `why` (one sentence ending with a period). Optional: `gate` (an answer it waits on, one of `GATES` in `lib/verdicts.mjs`), `briefing: true` (it reads the instruction file) and `tip` (a recommended check whose N/A keeps its remediation).
3. **Write the rubric bullet** in `ai-repo-readiness-audit/references/checks.md`, under its phase's heading and in the same order as `checks.json`: ``- **Title** `id` (`final`)``, with `candidate` for hybrid and `judgment` for ai. Say what gives each of Pass, Partial, Fail and N/A, or say plainly that an outcome can't happen (for example "never N/A"). If the phase's intro paragraph lists the checks that read its facts, add the ID there too.
4. **Score it** (script and hybrid only). Add `ai-repo-readiness-audit/scripts/lib/checks/<id>.mjs` exporting `check` with `id`, `needs`, optional `inputs` and `scoreAnyway`, and `score`. The format is in `references/verdicts.md`, "How a check is scored". The harness loads every top-level file that exports `check`; do not register it by hand. Shared helpers go in `lib/checks/lib/<topic>.mjs`, or in `lib/verdicts/helpers.mjs` when they are cross-cutting. Phase stays only in `checks.json`. `score` returns `{ status, evidence, remediation }`, `null` while an answer is still open, or a verdict with `confidence` set for one special result. It does not reimplement briefing Fail/N/A, unattended N/A, unread remote workflows, gates, the 200-character clip or skips; `buildVerdicts` does that. The answer-decided AI checks `ai-code-review`, `independent-ai-review` and `human-review` have modules too, and return `null` until the answer is in. The other AI checks have no module. If the check needs a fact the engine does not gather yet, add that fact in a detector `lib/harness.mjs` already runs (`lib/<phase>.mjs` or `lib/detectors/`) and point `needs` at the path. List the key in `references/verdicts.md`. A new detector module gets a line in `docs/ARCHITECTURE.md`.
5. **Test every outcome.** In `tests/scripts/<phase>*.test.mjs`, add a case for each status the rubric allows (Pass, Partial, Fail, N/A) and confirm each one is reachable by running the audit on a fixture repo (`makeRepo` and `runAudit` in `tests/scripts/helpers.mjs`), not only from hand-built facts.
6. **Record the ID**: append it to `ids` in `tests/scripts/fixtures/check-ids.json`.

Adding or removing a check shifts the report number of every check after it, so a test that names a check's place in the report uses `numberOf(id)`, never a number.

## Remove a check

1. Delete its ID from its criterion's `checks` list and its entry under `checks` in `checks.json`.
2. Delete its rubric bullet in `checks.md` and its module `lib/checks/<id>.mjs`, plus any facts, tests and `verdicts.md` keys only it used. Search for the ID (`rg -- '<id>'`) to catch prose in other rubrics and code comments.
3. Leave the ID in `ids` in `check-ids.json` and add it to `removed` with the release it left in (`"<id>": "removed in vX.Y.Z"`). Never delete it from `ids`.
4. Tell the person in the PR that saved `skips` naming the ID will now warn and be ignored.

## Before you finish

- Run `npm test`. The tests in `tests/scripts/checks.test.mjs` confirm that `checks.json`, the rubric bullets, the check modules and `check-ids.json` agree.
- Run `npm run lint:md`.
- Leave `docs/ai-native-audit.*` alone; they're this repo's own audit and are regenerated by running it.
- Read `git diff -- ai-repo-readiness-audit/scripts/lib/checks.json` and confirm no existing ID changed.
