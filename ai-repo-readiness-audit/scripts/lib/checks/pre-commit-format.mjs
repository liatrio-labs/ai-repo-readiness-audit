import { FORMATTERS, preCommitTool } from "./lib/pre-commit.mjs";

export const check = {
  id: "pre-commit-format",

  needs: ["guardrails.pre_commit.tools", "inventory.ecosystems"],
  inputs: [
    "guardrails.pre_commit.detected",
    "guardrails.pre_commit.tools.format",
    "guardrails.pre_commit.pre_push_only.format",
    "inventory.ecosystems.detected[].name",
  ],
  score: preCommitTool("format", FORMATTERS, "formatter"),
};
