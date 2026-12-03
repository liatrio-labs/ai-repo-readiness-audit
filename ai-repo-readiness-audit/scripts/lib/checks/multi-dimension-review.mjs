import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "multi-dimension-review",

  needs: ["code_review.review_dimensions", "code_review.ai_review_inferred"],
  inputs: [
    "answers.ai_review",
    "code_review.ai_review_inferred.configured",
    "code_review.review_dimensions.dimensions",
    "code_review.review_dimensions.hits",
    "code_review.review_dimensions.sources_scanned",
  ],
  score: (
    { code_review: { ai_review_inferred: ai, review_dimensions: d } },
    ctx,
  ) => {
    if (!ai.configured && ctx.ai_review !== "yes")
      return verdict(
        "N/A",
        "ai_review_inferred.configured: false — no AI review detected.",
      );
    const found = d.dimensions.map(
      (k) => `${k} (${d.hits[k].path}:${d.hits[k].line})`,
    );
    if (found.length >= 2)
      return verdict("Pass", `review_dimensions: ${list(found, 3)}.`);
    const where = d.sources_scanned.length
      ? ` in ${list(d.sources_scanned, 3)}`
      : "";
    const evidence =
      !found.length && !d.sources_scanned.length
        ? "No review config or AGENTS.md review lines to check for review dimensions."
        : `review_dimensions: ${found.length ? found.join(", ") : "none"}${where}.`;
    return verdict(
      found.length ? "Partial" : "Fail",
      evidence,
      "Add review instructions (e.g. CodeRabbit path_instructions) that name at least two angles: security, architecture, testability, conventions.",
    );
  },
};
