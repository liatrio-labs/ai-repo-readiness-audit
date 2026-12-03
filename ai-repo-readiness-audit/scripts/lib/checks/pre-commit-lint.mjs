import { LINTERS, preCommitTool, withSuppressions } from "./lib/pre-commit.mjs";

export const check = {
  id: "pre-commit-lint",

  needs: ["guardrails.pre_commit.tools", "inventory.ecosystems"],
  inputs: [
    "guardrails.pre_commit.detected",
    "guardrails.pre_commit.tools.lint",
    "guardrails.pre_commit.pre_push_only.lint",
    "inventory.ecosystems.detected[].name",
    "guardrails.lint_suppressions",
  ],
  score: (f) =>
    withSuppressions(
      preCommitTool("lint", LINTERS, "linter")(f),
      f.guardrails.lint_suppressions,
    ),
};
