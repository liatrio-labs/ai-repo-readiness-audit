import { verdict } from "../verdicts/helpers.mjs";
import { SECTION_HEADINGS } from "./lib/specs.mjs";

export const check = {
  id: "pr-template",

  needs: ["code_review.pr_template"],
  inputs: [
    "code_review.pr_template.exists",
    "code_review.pr_template.path",
    "code_review.pr_template.sections",
  ],
  score: ({ code_review: { pr_template: t } }) => {
    if (!t.exists) {
      return verdict(
        "Fail",
        "code_review.pr_template.exists: false — no PR template found.",
        "Add .github/pull_request_template.md that asks for the change's intent, testing and risk.",
      );
    }
    const s = t.sections ?? {};
    const found = Object.keys(SECTION_HEADINGS).filter((k) => s[k]);
    const missing = Object.keys(SECTION_HEADINGS).filter((k) => !s[k]);
    const hits = found.map((k) => `${k} (${s[k].path}:${s[k].line})`);
    if (!missing.length)
      return verdict("Pass", `PR template sections: ${hits.join(", ")}.`);
    return verdict(
      "Partial",
      `${t.path} has ${hits.length ? hits.join(", ") : "no summary, testing or risk section"}; missing ${missing.join(", ")}.`,
      `Add ${missing.map((k) => `"${SECTION_HEADINGS[k]}"`).join(" and ")} to ${t.path}.`,
    );
  },
};
