import { answerText, list, verdict } from "../verdicts/helpers.mjs";
import { specHome, homeName } from "./lib/specs.mjs";

export const check = {
  id: "issue-acceptance-criteria",

  needs: ["handoff.issue_templates"],
  inputs: [
    "answers.planning_workflow",
    "handoff.issue_templates.templates",
    "handoff.issue_templates.with_criteria",
  ],
  score: ({ handoff: { issue_templates: t } }, ctx) => {
    if (specHome(ctx.planning_workflow) === "elsewhere") {
      return verdict(
        "N/A",
        `Specs live in ${homeName(ctx.planning_workflow)} (${answerText(ctx, "planning_workflow")}), not in this host's issues.`,
      );
    }
    if (!t.templates.length) {
      return verdict(
        "Fail",
        "No issue templates in .github/ISSUE_TEMPLATE/ or .gitlab/issue_templates/.",
        'Add .github/ISSUE_TEMPLATE/feature.yml with a required "Acceptance criteria" field.',
      );
    }
    const hit = t.templates.find((x) => x.criteria);
    if (hit) {
      return verdict(
        "Pass",
        `${t.with_criteria}/${t.templates.length} issue templates ask for criteria, e.g. ${hit.path}:${hit.criteria.line} "${hit.criteria.text}".`,
      );
    }
    const first = t.templates[0];
    const where = first.format === "form" ? "a form field" : "a heading";
    return verdict(
      "Partial",
      `${list(
        t.templates.map((x) => x.path),
        2,
      )}: none asks for acceptance criteria, definition of done, done when or similar.`,
      `Give ${first.path} ${where} named "Acceptance criteria", "Definition of done", "When done" or "Success criteria" that asks for checkable outcomes.`,
    );
  },
};
