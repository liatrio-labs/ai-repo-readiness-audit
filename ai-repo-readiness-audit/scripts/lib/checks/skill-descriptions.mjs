import { list, verdict } from "../verdicts/helpers.mjs";
import { uncounted } from "./lib/evidence.mjs";

export const check = {
  id: "skill-descriptions",

  needs: ["skill_packages.detected"],
  inputs: [
    "skill_packages.detected",
    "skill_packages.all_have_descriptions",
    "skill_packages.packages[].has_description",
    "skill_packages.untracked",
  ],
  score: ({ skill_packages: p }) => {
    const note = uncounted(p);
    if (!p.detected)
      return verdict(
        "N/A",
        `skill_packages.detected: false — no committed skill packages.${note}`,
      );
    if (p.all_have_descriptions)
      return verdict(
        "Pass",
        `skill_packages.all_have_descriptions: true (${p.packages.length} packages).${note}`,
      );
    const missing = p.packages
      .filter((k) => !k.has_description)
      .map((k) => k.path);
    if (missing.length < p.packages.length) {
      return verdict(
        "Partial",
        `has_description: false for ${missing.length} of ${p.packages.length}: ${list(missing)}.${note}`,
        `Add a description: field to the SKILL.md frontmatter of ${list(missing)}.`,
      );
    }
    return verdict(
      "Fail",
      `has_description: false for all ${p.packages.length} skill_packages.${note}`,
      "Add a description: field to every SKILL.md frontmatter.",
    );
  },
};
