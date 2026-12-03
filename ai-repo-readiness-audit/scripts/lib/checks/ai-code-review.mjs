import { answerText, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "ai-code-review",

  needs: ["code_review.ai_review_inferred"],
  inputs: [
    "answers.ai_review",
    "code_review.ai_review_inferred.configured",
    "code_review.ai_review_inferred.model_evidence",
  ],
  score: ({ code_review: { ai_review_inferred: ai } }, ctx) => {
    if (ctx.ai_review === null) return null;
    const files = ai.configured
      ? `detected: ${ai.model_evidence}`
      : "no AI review config in the repo";
    const evidence = `${answerText(ctx, "ai_review")}; ${files}.`;
    if (ctx.ai_review === "yes") return verdict("Pass", evidence);
    if (ctx.ai_review === "partially") {
      return verdict(
        "Partial",
        evidence,
        "Run automated AI review on every pull request, not just some.",
      );
    }
    return verdict(
      "Fail",
      evidence,
      "Add automated AI review on pull requests (e.g. CodeRabbit, or a review workflow running a different model).",
    );
  },
};
