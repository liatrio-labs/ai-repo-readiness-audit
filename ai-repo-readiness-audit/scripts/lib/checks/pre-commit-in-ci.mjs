import { list, verdict } from "../verdicts/helpers.mjs";
import { coverageText } from "./lib/pre-commit.mjs";

export const check = {
  id: "pre-commit-in-ci",

  needs: ["guardrails.coverage", "guardrails.ci_workflows"],
  inputs: ["guardrails.coverage", "guardrails.ci_workflows.detected"],
  score: ({ guardrails: { coverage: cov, ci_workflows: ci } }) => {
    const evidence = `coverage (pre-commit/CI): ${coverageText(cov)}.`;
    if (!ci.detected) {
      return verdict(
        "Fail",
        "guardrails.ci_workflows.detected: false — nothing backs up pre-commit.",
        "Add a CI pipeline that reruns the pre-commit checks.",
      );
    }
    const local = Object.keys(cov).filter((c) => cov[c].pre_commit);
    const inCi = Object.keys(cov).filter((c) => cov[c].ci);
    if (local.length === 0) {
      return verdict(
        "Partial",
        `${evidence} No pre-commit checks to mirror${inCi.length ? `; CI runs ${list(inCi, 4)}` : ""}.`,
        "Run the same lint/format/typecheck/test categories in pre-commit and CI so both layers exist.",
      );
    }
    const missing = local.filter((c) => !cov[c].ci);
    if (missing.length === 0) return verdict("Pass", evidence);
    if (missing.length === local.length)
      return verdict(
        "Fail",
        evidence,
        `CI runs none of the pre-commit categories; add ${list(missing, 4)} to CI.`,
      );
    return verdict(
      "Partial",
      evidence,
      `Add ${list(missing, 4)} to CI so the pre-commit checks can't be skipped with --no-verify.`,
    );
  },
};
