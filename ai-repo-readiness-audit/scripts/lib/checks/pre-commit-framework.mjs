import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "pre-commit-framework",

  needs: ["guardrails.pre_commit"],
  inputs: [
    "guardrails.pre_commit.detected",
    "guardrails.pre_commit.frameworks[].name",
    "guardrails.pre_commit.frameworks[].config_path",
  ],
  score: ({ guardrails: { pre_commit: pc } }) => {
    if (pc.detected) {
      return verdict(
        "Pass",
        `pre_commit.detected: true; frameworks: ${list(pc.frameworks.map((f) => `${f.name} (${f.config_path})`))}.`,
      );
    }
    return verdict(
      "Fail",
      "guardrails.pre_commit.detected: false — no pre-commit framework config found.",
      "Add a pre-commit framework (pre-commit, lefthook, husky) running lint, format and test hooks.",
    );
  },
};
