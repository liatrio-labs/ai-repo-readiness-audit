import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "code-owners",

  needs: ["code_review.ownership"],
  inputs: [
    "code_review.ownership.file",
    "code_review.ownership.has_catch_all",
    "code_review.ownership.coverage_percent",
    "code_review.ownership.owners_files",
    "code_review.ownership.unowned_sample",
    "code_review.ownership.alternatives",
    "code_review.ownership.invalid_lines",
  ],
  score: ({ code_review: { ownership: o } }) => {
    const owners = o.owners_files.count;
    if (!o.file && !owners) {
      if (o.alternatives.length) {
        return {
          ...verdict(
            "Partial",
            `No CODEOWNERS or OWNERS files; ownership is configured in ${list(o.alternatives)}, which the script can't score for coverage.`,
            "Add a CODEOWNERS file (a `*` default owner plus path owners) so the host enforces owner review.",
          ),
          confidence: "candidate",
        };
      }
      return verdict(
        "Fail",
        "code_review.ownership.file: null and no OWNERS files — no declared code owners.",
        "Add a CODEOWNERS file with a `*` default owner; if ownership is managed at the org level, override to Partial with that justification.",
      );
    }
    const source = [
      o.file,
      owners ? `${owners} OWNERS file${owners === 1 ? "" : "s"}` : null,
    ]
      .filter(Boolean)
      .join(" + ");
    const evidence = `${source}: has_catch_all: ${o.has_catch_all}, coverage_percent: ${o.coverage_percent} of ${o.tracked_files} tracked files`;
    const bad = o.invalid_lines ?? [];
    if ((o.has_catch_all || o.coverage_percent >= 80) && bad.length) {
      return verdict(
        "Partial",
        `${o.invalid_count} invalid CODEOWNERS lines, e.g. ${o.file}:${bad[0].line} ${bad[0].reason}; ${evidence}.`,
        "Fix the invalid CODEOWNERS lines: owners must be @user, @org/team or an email, and each pattern must match a tracked file.",
      );
    }
    if (o.has_catch_all || o.coverage_percent >= 80)
      return verdict("Pass", `${evidence}.`);
    return verdict(
      "Partial",
      `${evidence}; unowned e.g. ${list(o.unowned_sample, 2)}.`,
      "Add a `*` default owner or path rules so at least 80% of tracked files have a code owner.",
    );
  },
};
