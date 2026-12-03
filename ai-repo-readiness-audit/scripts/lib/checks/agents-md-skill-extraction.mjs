import { verdict } from "../verdicts/helpers.mjs";
import { uncounted } from "./lib/evidence.mjs";

export const check = {
  id: "agents-md-skill-extraction",

  needs: ["briefing.total_lines", "skill_packages.detected"],
  score: ({ briefing: a, skill_packages: p }) => {
    if (a.total_lines <= 200)
      return verdict(
        "Pass",
        `briefing.total_lines: ${a.total_lines} (200 or fewer, with @ imports).`,
      );
    if (p.detected) {
      return verdict(
        "Pass",
        `briefing.total_lines: ${a.total_lines} > 200 but skill_packages.detected: true (${p.packages.length} packages).`,
      );
    }
    return verdict(
      "Fail",
      `briefing.total_lines: ${a.total_lines} > 200 (with @ imports) and skill_packages.detected: false.${uncounted(p)}`,
      "Extract AGENTS.md knowledge into installable skill packages and cut it, with its @ imports, to 100 lines.",
    );
  },
};
