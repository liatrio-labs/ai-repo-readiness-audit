import { candidate, list, verdict } from "../verdicts/helpers.mjs";
import { SHALLOW_NOTE, shallowOf } from "../detectors/history.mjs";

export const check = {
  id: "commit-and-branch-conventions",

  needs: ["agents_md_signals.conventions"],
  inputs: ["agents_md_signals.conventions", "git_history.shallow"],
  score: (facts) => {
    const {
      briefing: a,
      agents_md_signals: { conventions: c },
    } = facts;
    const where = (hits) =>
      hits.length
        ? `${a.actual_name}:${hits.map((h) => h.line).join(", ")}`
        : "none";
    const rate =
      c.conventional_rate === null
        ? "no commits"
        : `${c.conventional_subjects}/${c.recent_subjects} recent subjects conventional`;
    const cut = shallowOf(facts);
    const evidence = `${cut ? `${SHALLOW_NOTE}; ` : ""}commit: ${where(c.commit_lines)}; branch: ${where(c.branch_lines)}; config: ${c.configs.length ? list(c.configs, 2) : "none"}; ${rate}.`;
    const commit = c.commit_lines.length > 0;
    const branch = c.branch_lines.length > 0;
    const v =
      commit && branch
        ? verdict("Pass", evidence)
        : commit || branch
          ? verdict(
              "Partial",
              evidence,
              `Add ${commit ? "branch naming" : "commit message"} conventions to AGENTS.md.`,
            )
          : verdict(
              "Fail",
              evidence,
              "Specify commit message and branch naming conventions in AGENTS.md.",
            );
    return cut ? candidate(v) : v;
  },
};
