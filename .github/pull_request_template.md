<!-- Keep the body proportional to the diff. Small PRs: a few sentences
     per section. Prefer "n/a — …" over padding; don't restate the same
     fact in Why, Summary, and Testing. -->

## Linked issue

<!-- Use Fixes #n so merge closes the issue. If none: n/a — … -->

Fixes #

## Why

<!-- Problem / motivation. -->

## Summary

<!-- What this PR does. For tiny diffs, one or two sentences is enough. -->

## Testing

<!-- Commands run and what they showed. For a check change, note each
     outcome you tested (Pass, Partial, Fail, N/A). -->

## Risk and rollback

<!-- What could go wrong, and how to undo it. "Docs only; revert" is fine. -->

## Checklist

- [ ] Linked the issue (`Fixes #n`) or noted why there isn't one
- [ ] `npm run lint:md` and `npm test` pass (or `task lint:md`, `task test`)
- [ ] Tests cover every outcome of any check this changes (n/a if no check logic)
- [ ] Docs updated if behavior changed
- [ ] The PR title is a [conventional commit](https://github.com/liatrio-labs/ai-repo-readiness-audit/blob/main/CONTRIBUTING.md#conventional-commits)
