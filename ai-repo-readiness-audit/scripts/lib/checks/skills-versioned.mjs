import { candidate, list, verdict } from "../verdicts/helpers.mjs";
import { uncounted } from "./lib/evidence.mjs";
import { SHALLOW_NOTE, shallowOf } from "../detectors/history.mjs";

export const check = {
  id: "skills-versioned",

  needs: ["skill_packages.detected", "generated_at"],
  inputs: [
    "skill_packages.detected",
    "skill_packages.packages[].committed",
    "skill_packages.packages[].last_commit_iso",
    "skill_packages.untracked",
    "repo_first_commit_iso",
    "generated_at",
    "git_history.shallow",
  ],
  score: (facts) => {
    const {
      skill_packages: p,
      repo_first_commit_iso: first,
      generated_at: now,
    } = facts;
    const note = uncounted(p);
    if (!p.detected)
      return verdict(
        "N/A",
        `skill_packages.detected: false — no committed skill packages.${note}`,
      );
    const staged = p.packages
      .filter((k) => k.committed === false)
      .map((k) => k.path);
    if (staged.length) {
      return verdict(
        "Fail",
        `Staged but never committed: ${list(staged)}.${note}`,
        `Commit the skill packages: ${list(staged)}.`,
      );
    }
    const cutoff = new Date(now);
    cutoff.setUTCMonth(cutoff.getUTCMonth() - 6);
    const dated = p.packages.filter((k) => k.last_commit_iso);
    const latest = dated.reduce(
      (m, k) =>
        !m || Date.parse(k.last_commit_iso) > Date.parse(m.last_commit_iso)
          ? k
          : m,
      null,
    );
    const recent =
      latest && Date.parse(latest.last_commit_iso) >= cutoff.getTime();
    const young = first && Date.parse(first) >= cutoff.getTime();
    const latestText = latest
      ? `latest last_commit_iso ${latest.last_commit_iso} (${latest.path})`
      : "no last_commit_iso";
    // In a shallow clone the cut-off commit seems to add every file, so a
    // skill can only look newer than it is, and repo_first_commit_iso is
    // null: a Pass is a candidate; a Partial still holds.
    const cut = shallowOf(facts);
    const lead = cut ? `${SHALLOW_NOTE}; ` : "";
    if (recent) {
      const v = verdict(
        "Pass",
        `${lead}All ${p.packages.length} skill packages git_tracked; ${latestText}, within 6 months.${note}`,
      );
      return cut ? candidate(v) : v;
    }
    if (young)
      return verdict(
        "Pass",
        `All skill packages git_tracked; repo_first_commit_iso ${first} is under 6 months old.${note}`,
      );
    return verdict(
      "Partial",
      `${lead}All skill packages git_tracked but ${latestText} is over 6 months before generated_at.${note}`,
      "Review and update the skill packages; none has changed in over 6 months.",
    );
  },
};
