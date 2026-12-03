import { verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "human-review",

  needs: ["online"],
  inputs: [
    "online.status",
    "online.reviews.approving_review_count",
    "online.reviews.code_owner_reviews",
  ],
  score: ({ online: o }) => {
    if (o.status !== "answered" || !o.reviews) return null;
    const { approving_review_count: n, code_owner_reviews: owners } = o.reviews;
    // Without admin, GitHub's classic protection is 403 and only rulesets were
    // read, so a 0 there doesn't show the branch needs no approval.
    const source =
      o.complete === false
        ? `${o.provider} rulesets require`
        : `${o.provider} requires`;
    const unread =
      o.complete === false ? "; classic branch protection unreadable" : "";
    const evidence = `${source} ${n} approving review(s) on ${o.default_branch}${owners ? ", including code owners" : ""}${unread}.`;
    if (n >= 1) return verdict("Pass", evidence);
    return {
      ...verdict(
        "Partial",
        `${evidence} Check the docs for a human-review rule.`,
        `Require at least one approving human review on ${o.default_branch}, and say in AGENTS.md that AI review augments it.`,
      ),
      confidence: "candidate",
    };
  },
};
