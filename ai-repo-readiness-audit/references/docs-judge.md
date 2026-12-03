# Docs judge (Check `docs-match-code`)

This judge reads each key doc against the code as it is now and reports claims the code contradicts. Its findings score Check `docs-match-code`, Docs
match the code. The script gives Check `docs-match-code` no verdict; you score it.

## When to run it

Run it in Step 3, when you reach Check `docs-match-code`, on **every** doc in `wayfinding.docs_refs.docs` (README, AGENTS.md,
CONTRIBUTING and the development guide), however recently it changed: a recent edit doesn't prove the doc is right. Skip it when Wayfinding is out of scope.

For each doc, produce its input with:

```bash
node <skill-dir>/scripts/docs-judge-input.mjs <doc>
```

Run it from the audited repo. The output is capped at about 60 KB, and holds:

- the doc with line numbers;
- the commands and paths it names, each marked `found` or `NOT FOUND` (the paths are the same check as
  `wayfinding.docs_refs.broken`, which Check `doc-paths-resolve` scores);
- the current content of the files, scripts and targets it names (ARM's own outputs, `docs/ai-native-audit*` and
  `docs/ai-native-remediation.md`, and committed copies of this skill are named but not shown, and left out of the
  diffs);
- the code commits since the doc last changed: subjects, diff stat, and hunks, with the named paths first.

In a shallow clone (`git_history.shallow` in the facts) the input starts with a warning: the commits it lists are cut
off, and a doc older than the cut-off seems to change at it, so the list can read "(none)". Offer the deepen in Step 2
(`git fetch --depth=500`) before you get here. If the clone stays shallow, judge from the current content, not the
commit list, and start Check `docs-match-code`'s evidence with "Shallow clone, history cut off;".

## The judge prompt

Read the input, then answer this for the doc, using only that input:

> You check whether one project document still matches the code. The input has the DOC with line numbers, what it
> names and whether each exists, the current content of what it names, and the code commits since the doc last
> changed.
>
> Report each claim in the doc that the input shows is wrong or outdated: a command, option, API, file path, version
> requirement, default or described behaviour. Report only claims the input gives evidence for; don't guess about code
> you can't see. Ignore style and wording.
>
> For each, give `doc_line`, a short quote of the `claim`, `why` in one sentence, the `evidence` (a file path and
> line, a commit hash, or a diff hunk), and `confidence`: `high` when the input directly contradicts the claim,
> `medium` when it strongly suggests the claim is outdated, `low` otherwise.
>
> Reply with JSON only: `{"stale":[{"doc_line":0,"claim":"","why":"","evidence":"","confidence":"high"}]}`, or
> `{"stale":[]}` when nothing is stale.

Where your harness has subagents, you may run each doc's prompt in a fresh one with no tools, so one doc's reading
doesn't colour the next.

## Using the findings

- Keep only `high` and `medium` findings. In an earlier spike, low-confidence findings overlapped only about half the time
  between runs, and one wrong one repeated in every run.
- Score Check `docs-match-code` with its rubric in `references/checks.md`: Pass when no key doc has a kept finding, Partial when
  some do, Fail when every key doc does or one is mostly wrong.
- List each kept finding in Check `docs-match-code`'s evidence as `[judgment] <doc>:<doc_line> "<claim>": <why> (<evidence>)`. Name
  the commit when the input shows which one made the claim stale. With none, say which docs were judged.
- The findings never change another check: a stale path the judge also finds is Check `doc-paths-resolve`'s to score as well.
