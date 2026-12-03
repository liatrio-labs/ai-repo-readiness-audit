import { answerText, q, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "independent-ai-review",

  needs: ["code_review.ai_review_inferred"],
  inputs: [
    "answers.ai_review",
    "answers.ai_review_model",
    "code_review.ai_review_inferred.model_separation",
    "code_review.ai_review_inferred.model_evidence",
  ],
  score: ({ code_review: { ai_review_inferred: ai } }, ctx) => {
    if (ctx.ai_review === null) return null;
    if (ctx.ai_review === "no")
      return verdict(
        "N/A",
        `${answerText(ctx, "ai_review")} — no AI review to separate; "Automated AI code review is configured on PRs" Fails.`,
      );
    if (ctx.ai_review_model === null) return null;
    const answer = answerText(ctx, "ai_review_model");
    const files = ai.model_evidence ? `; detected: ${ai.model_evidence}` : "";
    const fix =
      "Run AI review in a different model or a fresh context from the development agent.";
    if (
      ctx.ai_review_model === "different-model" ||
      ctx.ai_review_model === "fresh-context"
    )
      return verdict("Pass", `${answer}${files}.`);
    if (ctx.ai_review_model === "same-agent")
      return verdict(
        "Fail",
        `${answer} — one agent and session write and review${files}.`,
        fix,
      );
    const sep = `ai_review_inferred.model_separation: ${q(ai.model_separation)}`;
    if (ai.model_separation === "different")
      return verdict("Pass", `${answer}; ${sep}${files}.`);
    if (ai.model_separation === "same")
      return verdict("Fail", `${answer}; ${sep}${files}.`, fix);
    return {
      ...verdict(
        "Partial",
        `${answer}; ${sep} — review configs don't show the model; check AGENTS.md.`,
        "Document which model reviews PRs, and that it differs from the development agent, in AGENTS.md or the review config.",
      ),
      confidence: "candidate",
    };
  },
};
