<!-- Keep the body proportional to the diff. Small PRs: a few sentences
     per section. Prefer "n/a — …" over padding; don't restate the same
     fact in Why, Summary, and Testing. Write for a ~30-second human scan:
     value first; leave line-by-line tours to the Files tab. See
     CONTRIBUTING.md, "Write the PR for the diff". -->

## Linked issue

<!-- Use Fixes #n so merge closes the issue. If none: n/a — … -->

Fixes #

## Why

<!-- Problem / why this is worth merging. Lead with usefulness or risk
     reduced — not implementation. -->

## Summary

<!-- What landed and what's in/out of scope. For tiny diffs, one or two
     sentences is enough. If you add a net-new tool or dependency: name +
     docs link + one-line "what it is" + how we use it here (runtime vs
     dev-only, required vs opt-in). -->

## Testing

<!-- Commands run and what they showed. Don't re-explain the design. For
     a check change, note each outcome you tested (Pass, Partial, Fail,
     N/A). -->

## Risk and rollback

<!-- What could go wrong, and how to undo it. "Docs only; revert" is fine. -->

## Checklist

- [ ] Linked the issue (`Fixes #n`) or noted why there isn't one
- [ ] `npm run lint:md` and `npm test` pass (or `task lint:md`, `task test`)
- [ ] Tests cover every outcome of any check this changes (n/a if no check logic)
- [ ] Docs updated if behavior changed
- [ ] The PR title is a [conventional commit](https://github.com/liatrio-labs/ai-repo-readiness-audit/blob/main/CONTRIBUTING.md#conventional-commits)
