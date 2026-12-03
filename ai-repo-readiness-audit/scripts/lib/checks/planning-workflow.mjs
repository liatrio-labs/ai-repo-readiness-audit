import { answerText, list, verdict } from "../verdicts/helpers.mjs";
import { ASK_SPECS, SPECS_TIP, specHome, homeName } from "./lib/specs.mjs";

export const check = {
  id: "planning-workflow",

  needs: ["specs.planning_mentions"],
  inputs: ["answers.planning_workflow", "specs.planning_mentions"],
  score: ({ specs }, ctx) => {
    const answer = ctx.planning_workflow;
    const home = specHome(answer);
    if (home === "no")
      return verdict(
        "Fail",
        `${answerText(ctx, "planning_workflow")}: no specs are written before work.`,
        SPECS_TIP,
      );
    if (home === "github" || home === "gitlab") {
      const cli = home === "github" ? "gh issue list" : "glab issue list";
      return {
        ...verdict(
          "Pass",
          `Specs live in ${homeName(answer)} (${answerText(ctx, "planning_workflow")}): look there read-only (\`${cli}\`) for an issue that documents what to build, and cite it; none is a Partial.`,
          SPECS_TIP,
        ),
        confidence: "candidate",
      };
    }
    if (home === "yes")
      return verdict(
        "Pass",
        `${answerText(ctx, "planning_workflow")}: specs are written before work.`,
      );
    if (home === "elsewhere")
      return verdict(
        "Pass",
        `Specs live in ${homeName(answer)} (${answerText(ctx, "planning_workflow")}).`,
      );
    const hits = specs.planning_mentions ?? [];
    const hint = hits.length
      ? ` ${list(
          hits
            .slice(0, 2)
            .map((h) => `${h.file}:${h.line} "${h.text.slice(0, 50)}"`),
          2,
        )} may say where.`
      : "";
    return verdict("N/A", `Not answered: ${ASK_SPECS}${hint}`);
  },
};
