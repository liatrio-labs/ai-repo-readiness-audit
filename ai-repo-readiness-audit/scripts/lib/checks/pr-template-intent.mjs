import { list, verdict } from "../verdicts/helpers.mjs";
import { hitQuote as at } from "./lib/evidence.mjs";

export const check = {
  id: "pr-template-intent",

  needs: ["code_review.pr_template.intent_prompts"],
  inputs: [
    "code_review.pr_template.exists",
    "code_review.pr_template.template_paths",
    "code_review.pr_template.intent_prompts",
    "code_review.pr_template.change_prompts",
  ],
  score: ({ code_review: { pr_template: t } }) => {
    if (!t.exists)
      return verdict(
        "N/A",
        "code_review.pr_template.exists: false — no template to evaluate.",
      );
    if (t.intent_prompts.length)
      return verdict("Pass", `Intent prompt: ${at(t.intent_prompts[0])}.`);
    const fix =
      'Add an intent prompt to the PR template, e.g. "## Why — what problem does this solve?".';
    if (t.change_prompts.length) {
      return verdict(
        "Partial",
        `No why/problem/motivation prompt in ${list(t.template_paths, 2)}; only change prompts, e.g. ${at(t.change_prompts[0])}.`,
        fix,
      );
    }
    return verdict(
      "Fail",
      `No intent or change prompts in ${list(t.template_paths, 2)}.`,
      fix,
    );
  },
};
