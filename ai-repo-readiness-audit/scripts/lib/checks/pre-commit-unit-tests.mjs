import { list, verdict } from "../verdicts/helpers.mjs";
import { pushOnly } from "./lib/pre-commit.mjs";

export const check = {
  id: "pre-commit-unit-tests",

  needs: ["guardrails.pre_commit.tools", "guardrails.ci_workflows.tools"],
  inputs: [
    "guardrails.pre_commit.tools.test",
    "guardrails.pre_commit.pre_push_only.test",
    "guardrails.ci_workflows.tools.test",
  ],
  score: ({ guardrails: { pre_commit: pc, ci_workflows: ci } }) => {
    if (pushOnly(pc, "test")) {
      return verdict(
        "Partial",
        `pre_commit.tools.test: ${list(pc.tools.test)} — pre-push only (pre_commit.pre_push_only.test).`,
        "Run the fast unit tests on pre-commit too, so feedback comes before each commit rather than at push.",
      );
    }
    if (pc.tools.test.length)
      return verdict("Pass", `pre_commit.tools.test: ${list(pc.tools.test)}.`);
    if (ci.tools.test.length) {
      return verdict(
        "Partial",
        `pre_commit.tools.test: []; ci_workflows.tools.test: ${list(ci.tools.test)} — tests run in CI only.`,
        "Run the fast unit tests in pre-commit (or pre-push) so the agent gets test feedback before CI.",
      );
    }
    return verdict(
      "Fail",
      "pre_commit.tools.test: [] and ci_workflows.tools.test: [] — no test runner wired anywhere.",
      "Wire the unit test runner into pre-commit and CI.",
    );
  },
};
